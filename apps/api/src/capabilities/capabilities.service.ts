import { memberships } from "@marquekey/db/members";
import { defineMessage } from "@marquekey/i18n";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import type { CapabilityEntry, CapabilityLimitKey } from "@marquekey/platform/entries";
import type { License } from "@marquekey/sdk";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { currentPlanVersionOf, planChangeUrl } from "../cloud-plans/cloud-plans.service.ts";
import type { Actor, Deps, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import type { Capability } from "../infra/http.ts";
import { instanceSetting } from "../infra/settings.ts";
import { currentLicense, isPoc, type LicenseDeps, stateOf, upgradeUrl } from "../license/license.service.ts";

type CapabilityStatus = "enabled" | "locked";

type GateDeps = LicenseDeps & Pick<Deps, "config">;

interface Gate {
  has(capability: Capability): boolean;
  limit(limitKey: CapabilityLimitKey): number | null;
}

const POC_GATE: Gate = { has: () => true, limit: () => null };

const LOCKED_GATE: Gate = { has: () => false, limit: () => 0 };

const CAPABILITY_OF_LIMIT = new Map(
  (Object.entries(CAPABILITIES) as [Capability, CapabilityEntry][]).flatMap(([capability, entry]) =>
    entry.limitKey ? [[entry.limitKey, capability] as const] : [],
  ),
);

function licenseGate(license: License | null): Gate {
  if (!license) {
    return LOCKED_GATE;
  }
  return {
    has: (capability) => license.has(capability),
    limit: (limitKey) => {
      const limit = license.limit(limitKey);
      return Number.isFinite(limit) ? limit : null;
    },
  };
}

async function instanceGate(deps: LicenseDeps): Promise<Gate> {
  return isPoc(deps) ? POC_GATE : licenseGate(await currentLicense(deps));
}

async function planGate(deps: LicenseDeps, vendorId: string | null): Promise<Gate | null> {
  if (!(await instanceSetting(deps.db, "cloud.plans.enforced"))) {
    return null;
  }
  const plan = vendorId === null ? null : await currentPlanVersionOf(deps.db, vendorId, deps.now());
  if (!plan) {
    return LOCKED_GATE;
  }
  return {
    has: (capability) => plan.capabilities.has(capability),
    limit: (limitKey) => plan.limits[limitKey] ?? null,
  };
}

async function upgradeUrlOf(deps: GateDeps, capability: Capability): Promise<string> {
  const entry: CapabilityEntry = CAPABILITIES[capability];
  if (entry.scope === "vendor" && (await instanceSetting(deps.db, "cloud.plans.enforced"))) {
    return planChangeUrl(deps.config.MARQUEKEY_PUBLIC_URL);
  }
  return upgradeUrl;
}

async function gateOf(deps: LicenseDeps, capability: Capability, vendorId: string | null): Promise<Gate> {
  const entry: CapabilityEntry = CAPABILITIES[capability];
  const plan = entry.scope === "vendor" ? await planGate(deps, vendorId) : null;
  return plan ?? instanceGate(deps);
}

export async function capabilityStatus(
  deps: LicenseDeps,
  capability: Capability,
  vendorId: string | null,
): Promise<CapabilityStatus> {
  return (await gateOf(deps, capability, vendorId)).has(capability) ? "enabled" : "locked";
}

function notLicensed(capability: Capability, upgradeUrl: string) {
  return new AppError(
    "feature_not_licensed",
    defineMessage("{capability} is not included in the license of this Marquekey"),
    { capability },
    { capability, upgradeUrl },
  );
}

export async function assertCapabilityEnabled(
  deps: GateDeps,
  capability: Capability,
  vendorId: string | null,
): Promise<void> {
  if ((await capabilityStatus(deps, capability, vendorId)) === "enabled") {
    return;
  }
  throw notLicensed(capability, await upgradeUrlOf(deps, capability));
}

export interface CapabilityGate {
  status(capability: Capability): CapabilityStatus;
  assertEnabled(capability: Capability): void;
}

export async function capabilityGate(
  deps: GateDeps,
  capabilities: readonly Capability[],
  vendorId: string | null,
): Promise<CapabilityGate> {
  const isVendorScoped = (capability: Capability) => CAPABILITIES[capability].scope === "vendor";
  const plan = capabilities.some(isVendorScoped) ? await planGate(deps, vendorId) : null;
  const gateFor = (capability: Capability) => (isVendorScoped(capability) ? plan : null);
  const instance = capabilities.some((capability) => gateFor(capability) === null) ? await instanceGate(deps) : null;
  const known = new Set(capabilities);
  const status = (capability: Capability): CapabilityStatus => {
    const gate = gateFor(capability) ?? instance;
    if (!known.has(capability) || !gate) {
      throw new Error(`the capability ${capability} was not read for this gate`);
    }
    return gate.has(capability) ? "enabled" : "locked";
  };
  return {
    status,
    assertEnabled: (capability) => {
      if (status(capability) === "enabled") {
        return;
      }
      const usesPlan = gateFor(capability) !== null;
      throw notLicensed(capability, usesPlan ? planChangeUrl(deps.config.MARQUEKEY_PUBLIC_URL) : upgradeUrl);
    },
  };
}

function capabilityOfLimit(limitKey: CapabilityLimitKey): Capability {
  const capability = CAPABILITY_OF_LIMIT.get(limitKey);
  if (!capability) {
    throw new Error(`the limit key ${limitKey} has no capability`);
  }
  return capability;
}

export async function capabilityLimit(
  deps: LicenseDeps,
  limitKey: CapabilityLimitKey,
  vendorId: string | null,
): Promise<number | null> {
  return (await gateOf(deps, capabilityOfLimit(limitKey), vendorId)).limit(limitKey);
}

interface LimitUse {
  vendorId: string;
  limitKey: CapabilityLimitKey;
  used: number;
  actor: Actor;
}

async function recordLimitReached(deps: Pick<LicenseDeps, "db" | "now">, input: LimitUse, limit: number) {
  await deps.db.transaction((tx) =>
    recordEvent(tx, input.actor, {
      action: "capability.limit_reached",
      vendorId: input.vendorId,
      at: deps.now(),
      data: { limitKey: input.limitKey, limit, used: input.used },
    }),
  );
}

async function limitReached(deps: GateDeps, input: LimitUse, limit: number) {
  const { limitKey, used } = input;
  return new AppError(
    "marquekey_limit_reached",
    defineMessage("The license of this Marquekey allows {limit} for {limitKey}"),
    { limit, limitKey },
    { limitKey, limit, used, upgradeUrl: await upgradeUrlOf(deps, capabilityOfLimit(limitKey)) },
  );
}

export async function assertWithinLimit(deps: GateDeps, input: LimitUse): Promise<void> {
  const limit = await capabilityLimit(deps, input.limitKey, input.vendorId);
  if (limit === null || input.used < limit) {
    return;
  }
  await recordLimitReached(deps, input, limit);
  throw await limitReached(deps, input, limit);
}

export async function limitReachedInTransaction(deps: GateDeps, input: LimitUse, limit: number) {
  return (await limitReached(deps, input, limit)).withAfterRollback((scoped) =>
    recordLimitReached(scoped, input, limit),
  );
}

const DAY_MS = 86_400_000;

type Viewer = Pick<Session, "userId" | "vendorId" | "user">;

async function seesOwnLicense(deps: GateDeps, viewer: Viewer | null, isCloudPlan: boolean) {
  if (!viewer) {
    return false;
  }
  if (viewer.user.isInstanceOperator) {
    return true;
  }
  if (isCloudPlan || viewer.vendorId === null) {
    return false;
  }
  const [member] = await deps.db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.vendorId, viewer.vendorId), eq(memberships.userId, viewer.userId)));
  return member?.role === "owner";
}

async function noticeOf(deps: GateDeps, license: License | null, state: ReturnType<typeof stateOf> | "poc") {
  const details = license?.details;
  if (!details || (state !== "valid" && state !== "grace")) {
    return null;
  }
  if (state === "grace") {
    return { kind: "grace" as const, endsAt: details.graceUntil };
  }
  const endsAt = details.contractEndsAt ?? details.expiresAt;
  const days = await instanceSetting(deps.db, "ownLicense.expiringNoticeDays");
  const isExpiring = Date.parse(endsAt) - deps.now().getTime() <= days * DAY_MS;
  return isExpiring ? { kind: "expiring" as const, endsAt } : null;
}

export async function listCapabilities(deps: GateDeps, vendorId: string | null, viewer: Viewer | null = null) {
  const poc = isPoc(deps);
  const license = poc ? null : await currentLicense(deps);
  const instance = poc ? POC_GATE : licenseGate(license);
  const plan = await planGate(deps, vendorId);
  const capabilities = Object.keys(CAPABILITIES) as Capability[];
  const items = capabilities.map((capability) => {
    const entry: CapabilityEntry = CAPABILITIES[capability];
    const gate = entry.scope === "vendor" && plan ? plan : instance;
    const isEnabled = gate.has(capability);
    return {
      capability,
      tier: entry.tier,
      scope: entry.scope,
      status: isEnabled ? ("enabled" as const) : ("locked" as const),
      limitKey: entry.limitKey ?? null,
      limit: entry.limitKey && isEnabled ? gate.limit(entry.limitKey) : null,
    };
  });
  const planUpgradeUrl = plan ? planChangeUrl(deps.config.MARQUEKEY_PUBLIC_URL) : upgradeUrl;
  const state = poc ? ("poc" as const) : stateOf(license);
  const notice = (await seesOwnLicense(deps, viewer, plan !== null)) ? await noticeOf(deps, license, state) : null;
  return { state, upgradeUrl: planUpgradeUrl, notice, items };
}
