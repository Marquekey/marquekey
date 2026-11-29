import { authPolicies } from "@marquekey/db/auth-policies";
import { defineMessage } from "@marquekey/i18n";
import { addHours, addMinutes } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import type { BaseDeps, Deps, Principal, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { identityExtensions } from "../infra/identity.ts";
import { readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";

export interface AuthPolicyInput {
  sessionMaxAgeHours: number | null;
  sessionIdleMinutes: number | null;
}

interface AuthPolicyChange extends AuthPolicyInput {
  ssoRequired?: boolean | undefined;
}

async function instanceLimits(deps: BaseDeps) {
  const settings = await readSettings(deps.db, ["auth.sessionTtlHours", "auth.sessionIdleMinutes"]);
  return {
    sessionMaxAgeHours: settings["auth.sessionTtlHours"],
    sessionIdleMinutes: settings["auth.sessionIdleMinutes"],
  };
}

async function vendorAuthPolicy(deps: BaseDeps, vendorId: string) {
  const [row] = await deps.db.select().from(authPolicies).where(eq(authPolicies.vendorId, vendorId));
  return {
    sessionMaxAgeHours: row?.sessionMaxAgeHours ?? null,
    sessionIdleMinutes: row?.sessionIdleMinutes ?? null,
    ssoRequired: row?.ssoRequired ?? false,
  };
}

export async function isSessionWithinPolicy(deps: BaseDeps, vendorId: string, session: Session) {
  return sessionWithinPolicy(await vendorAuthPolicy(deps, vendorId), session, deps.now());
}

export function sessionWithinPolicy(policy: AuthPolicyInput, session: Session, now: Date) {
  const isTooOld =
    policy.sessionMaxAgeHours !== null && addHours(session.authenticatedAt, policy.sessionMaxAgeHours) < now;
  const isIdle =
    policy.sessionIdleMinutes !== null && addMinutes(session.lastActiveAt, policy.sessionIdleMinutes) < now;
  return !isTooOld && !isIdle;
}

export async function getAuthPolicy(deps: BaseDeps, principal: Principal) {
  return { ...(await vendorAuthPolicy(deps, principal.vendorId)), instance: await instanceLimits(deps) };
}

export async function updateAuthPolicy(deps: Deps, principal: Principal, input: AuthPolicyChange) {
  const current = await vendorAuthPolicy(deps, principal.vendorId);
  const ssoRequired = input.ssoRequired ?? current.ssoRequired;
  await assertOwnerProof(deps, principal);
  const limits = await instanceLimits(deps);
  for (const field of ["sessionMaxAgeHours", "sessionIdleMinutes"] as const) {
    const value = input[field];
    if (value !== null && value > limits[field]) {
      throw new AppError(
        "invalid_request",
        defineMessage("{field}: at most {max} on this instance"),
        { field, max: limits[field] },
        { setting: field },
      );
    }
  }
  const isTurningOnSso = ssoRequired && !current.ssoRequired;
  if (isTurningOnSso) {
    await assertCapabilityEnabled(deps, "auth.sso", principal.vendorId);
  }
  const values = {
    sessionMaxAgeHours: input.sessionMaxAgeHours,
    sessionIdleMinutes: input.sessionIdleMinutes,
    ssoRequired,
  };
  await deps.db.transaction(async (tx) => {
    if (isTurningOnSso) {
      for (const extension of await identityExtensions()) {
        await extension.assertRequirementPossible(tx, principal.vendorId);
      }
    }
    await tx
      .insert(authPolicies)
      .values({ vendorId: principal.vendorId, ...values, updatedAt: deps.now() })
      .onConflictDoUpdate({ target: authPolicies.vendorId, set: { ...values, updatedAt: deps.now() } });
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      { action: "auth_policy.updated", vendorId: principal.vendorId, at: deps.now(), data: { ...values } },
    );
  });
  return getAuthPolicy(deps, principal);
}
