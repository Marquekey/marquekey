import type { z } from "@hono/zod-openapi";
import { apiKeys } from "@marquekey/db/api-keys";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { describeSessionLife, signOutCliSession } from "../sessions/sessions.service.ts";
import { hasPendingReauth } from "./cli.login.ts";
import type { CliInfoSchema, CliUpdateSchema, CurrentCredentialSchema } from "./cli.schemas.ts";

export const MINIMUM_CLI_VERSION = "0.0.1";

export function describeCli(): z.infer<typeof CliInfoSchema> {
  return { api: "v1", minimumCliVersion: MINIMUM_CLI_VERSION, install: null };
}

export function findCliUpdate(deps: BaseDeps): z.infer<typeof CliUpdateSchema> {
  return { serverVersion: deps.config.MARQUEKEY_VERSION, latest: null, reason: "updates_disabled" };
}

async function apiKeyOf(deps: BaseDeps, principal: Principal) {
  const [key] = await deps.db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, principal.apiKey?.id ?? ""), eq(apiKeys.vendorId, principal.vendorId)));
  if (!key) {
    throw new AppError("credential_invalid", defineMessage("this API key no longer exists"));
  }
  return {
    id: key.id,
    name: key.name,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes,
    expiresAt: key.expiresAt?.toISOString() ?? null,
  };
}

export async function describeCredential(
  deps: BaseDeps,
  principal: Principal,
): Promise<z.infer<typeof CurrentCredentialSchema>> {
  const [found] = await deps.db
    .select({
      user: { id: users.id, name: users.name, email: users.email },
      vendor: { id: vendors.id, name: vendors.name, slug: vendors.slug },
    })
    .from(users)
    .innerJoin(vendors, eq(vendors.id, principal.vendorId))
    .where(eq(users.id, principal.userId));
  if (!found) {
    throw new AppError("unauthenticated", defineMessage("sign in to continue"));
  }
  const { session } = principal;
  const common = {
    ...found,
    role: principal.role,
    mode: principal.mode,
    serverVersion: deps.config.MARQUEKEY_VERSION,
  };
  if (!session) {
    const keyDetail = await apiKeyOf(deps, principal);
    return { ...common, kind: "api_key", modeMax: null, expiresAt: keyDetail.expiresAt, keyDetail };
  }
  const life = await describeSessionLife(deps, session);
  return {
    ...common,
    kind: session.kind === "cli" ? "cli_session" : "session",
    modeMax: session.modeMax,
    expiresAt: life.expiresAt,
    session: {
      id: session.id,
      expiresAt: life.expiresAt,
      idleExpiresAt: life.idleExpiresAt,
      authMethod: session.authMethod,
      reauthenticatedAt: session.reauthenticatedAt?.toISOString() ?? null,
      emailLogin: life.hasPassword,
      pendingReauth: session.kind === "cli" && (await hasPendingReauth(deps, session.id)),
    },
  };
}

export async function signOutCredential(deps: BaseDeps, principal: Principal) {
  if (!principal.session) {
    throw new AppError(
      "invalid_request",
      defineMessage("an API key is revoked in the dashboard; this only signs out a CLI session"),
    );
  }
  if (principal.session.kind !== "cli") {
    throw new AppError(
      "invalid_request",
      defineMessage("this only signs out a CLI session; sign out of the dashboard there"),
    );
  }
  await signOutCliSession(deps, principal.session);
  return { status: true as const };
}
