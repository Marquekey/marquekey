import type { Db, Tx } from "@marquekey/db";
import { vendorSubscriptions } from "@marquekey/db/cloud-billing";
import {
  type CloudPlanKind,
  type CloudSla,
  type CloudSupportLevel,
  cloudPlanPrices,
  cloudPlans,
  cloudPlanVersions,
  type VendorPlanAssigner,
  type VendorPlanChangeReason,
  vendorPlanChanges,
  vendorPlans,
} from "@marquekey/db/cloud-plans";
import { defineMessage, type Locale } from "@marquekey/i18n";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import { newId } from "@marquekey/platform/ids";
import { type AnyColumn, and, desc, eq, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor } from "../infra/context.ts";
import { translate } from "../infra/i18n.ts";
import { instanceSetting } from "../infra/settings.ts";

export const DEV_PLAN_KEY = "dev";

export const INTERNAL_PLAN_KEY = "internal";

export const PLAN_CHANGE_PATH = "/dashboard/billing";

export function planChangeUrl(publicUrl: string): string {
  return new URL(PLAN_CHANGE_PATH, publicUrl).toString();
}

const POWERED_BY = defineMessage("Powered by Marquekey");
const POWERED_BY_URL = "https://marquekey.com";

export const BASE_CAPABILITIES: readonly string[] = ["usage.metering", "data.portability"];

const OPERATOR_ONLY_CAPABILITIES: readonly string[] = ["trust.kms"];

const ASSIGNABLE_CAPABILITIES = Object.entries(CAPABILITIES).filter(
  ([name, entry]) => entry.scope === "vendor" && !OPERATOR_ONLY_CAPABILITIES.includes(name),
);

export const PLAN_CAPABILITIES: readonly string[] = ASSIGNABLE_CAPABILITIES.map(([name]) => name);

export const PLAN_LIMIT_KEYS: readonly string[] = ASSIGNABLE_CAPABILITIES.flatMap(([, entry]) =>
  "limitKey" in entry ? [entry.limitKey] : [],
);

const SCALE_CAPABILITIES = [
  ...BASE_CAPABILITIES,
  ...Object.entries(CAPABILITIES)
    .filter(
      ([name, entry]) =>
        entry.scope === "vendor" &&
        (entry.owner === "07" || entry.owner === "08") &&
        !OPERATOR_ONLY_CAPABILITIES.includes(name),
    )
    .map(([name]) => name),
];

interface SeededPlan {
  key: string;
  kind: CloudPlanKind;
  name: string;
  isSelfService: boolean;
  supportLevel: CloudSupportLevel;
  sla: CloudSla;
  limits: { activeLicenses: number; products: number; users: number; domains: number };
  capabilities: readonly string[];
  quotas: Record<string, number>;
  monthlyUsdCents: number | null;
}

interface QuotaInput {
  emails: number;
  api: number;
  webhooks: number;
  instance: number;
  eventDays: number;
}

function quotasOf({ emails, api, webhooks, instance, eventDays }: QuotaInput) {
  return {
    "quotas.emailsPerMonth": emails,
    "quotas.apiRequestsPerMinute": api,
    "quotas.webhookDeliveriesPerMinute": webhooks,
    "quotas.instanceRequestsPerMinutePerProduct": instance,
    "quotas.importRowsPerJob": 100_000,
    "events.retentionDays": eventDays,
  };
}

const SCALE_LIMITS = { activeLicenses: 10_000, products: 100, users: 50, domains: 50 };

const SEEDED_PLANS: readonly SeededPlan[] = [
  {
    key: DEV_PLAN_KEY,
    kind: "standard",
    name: "Dev",
    isSelfService: true,
    supportLevel: "community",
    sla: "none",
    limits: { activeLicenses: 100, products: 1, users: 1, domains: 0 },
    capabilities: BASE_CAPABILITIES,
    quotas: quotasOf({ emails: 1_000, api: 120, webhooks: 60, instance: 600, eventDays: 90 }),
    monthlyUsdCents: null,
  },
  {
    key: "starter",
    kind: "standard",
    name: "Starter",
    isSelfService: true,
    supportLevel: "email_72h",
    sla: "none",
    limits: { activeLicenses: 500, products: 10, users: 5, domains: 2 },
    capabilities: BASE_CAPABILITIES,
    quotas: quotasOf({ emails: 10_000, api: 600, webhooks: 300, instance: 3_000, eventDays: 365 }),
    monthlyUsdCents: 2_900,
  },
  {
    key: "growth",
    kind: "standard",
    name: "Growth",
    isSelfService: true,
    supportLevel: "email_24h",
    sla: "99_9",
    limits: { activeLicenses: 2_500, products: 25, users: 15, domains: 10 },
    capabilities: BASE_CAPABILITIES,
    quotas: quotasOf({ emails: 50_000, api: 1_200, webhooks: 600, instance: 6_000, eventDays: 365 }),
    monthlyUsdCents: 9_900,
  },
  {
    key: "scale",
    kind: "standard",
    name: "Scale",
    isSelfService: true,
    supportLevel: "email_24h",
    sla: "99_9",
    limits: SCALE_LIMITS,
    capabilities: SCALE_CAPABILITIES,
    quotas: quotasOf({ emails: 200_000, api: 3_000, webhooks: 1_200, instance: 15_000, eventDays: 730 }),
    monthlyUsdCents: 29_900,
  },
  {
    key: "enterprise",
    kind: "standard",
    name: "Enterprise",
    isSelfService: false,
    supportLevel: "contract",
    sla: "contract",
    limits: SCALE_LIMITS,
    capabilities: SCALE_CAPABILITIES,
    quotas: quotasOf({ emails: 200_000, api: 3_000, webhooks: 1_200, instance: 15_000, eventDays: 730 }),
    monthlyUsdCents: null,
  },
  {
    key: INTERNAL_PLAN_KEY,
    kind: "internal",
    name: "Internal",
    isSelfService: false,
    supportLevel: "contract",
    sla: "contract",
    limits: SCALE_LIMITS,
    capabilities: SCALE_CAPABILITIES,
    quotas: quotasOf({ emails: 200_000, api: 3_000, webhooks: 1_200, instance: 15_000, eventDays: 730 }),
    monthlyUsdCents: null,
  },
];

const YEARLY_MONTHS_CHARGED = 12 * 0.8;

export function seededPlanTerms() {
  return SEEDED_PLANS.filter((plan) => plan.kind === "standard").map((plan) => ({
    key: plan.key,
    name: plan.name,
    maxActiveLicenses: plan.limits.activeLicenses,
    monthlyCents: plan.monthlyUsdCents,
  }));
}

export async function seedCloudPlans(tx: Tx, at: Date): Promise<string[]> {
  const seeded: string[] = [];
  for (const [position, plan] of SEEDED_PLANS.entries()) {
    const [created] = await tx
      .insert(cloudPlans)
      .values({
        id: newId("cpl_", at),
        key: plan.key,
        kind: plan.kind,
        name: plan.name,
        public: plan.kind === "standard",
        selfService: plan.isSelfService,
        supportLevel: plan.supportLevel,
        sla: plan.sla,
        position,
        createdAt: at,
      })
      .onConflictDoNothing({ target: cloudPlans.key })
      .returning({ id: cloudPlans.id });
    if (!created) {
      continue;
    }
    await tx.insert(cloudPlanVersions).values({
      id: newId("cpv_", at),
      planId: created.id,
      maxActiveLicenses: plan.limits.activeLicenses,
      maxProducts: plan.limits.products,
      maxUsers: plan.limits.users,
      maxDomains: plan.limits.domains,
      capabilities: [...plan.capabilities],
      quotas: plan.quotas,
      poweredBy: plan.key === DEV_PLAN_KEY,
      customDomains: plan.limits.domains > 0,
      applies: "immediate",
      effectiveFrom: at,
      createdAt: at,
    });
    if (plan.monthlyUsdCents !== null) {
      await tx.insert(cloudPlanPrices).values([
        { planId: created.id, interval: "month", currency: "usd", amount: plan.monthlyUsdCents, createdAt: at },
        {
          planId: created.id,
          interval: "year",
          currency: "usd",
          amount: Math.round(plan.monthlyUsdCents * YEARLY_MONTHS_CHARGED),
          createdAt: at,
        },
      ]);
    }
    seeded.push(plan.key);
  }
  return seeded;
}

export async function planIdOfKey(tx: Tx, key: string): Promise<string | null> {
  const [plan] = await tx
    .select({ id: cloudPlans.id })
    .from(cloudPlans)
    .where(and(eq(cloudPlans.key, key), isNull(cloudPlans.archivedAt)));
  return plan?.id ?? null;
}

export async function assignVendorPlan(
  tx: Tx,
  input: { vendorId: string; planId: string; assignedBy: VendorPlanAssigner; at: Date },
) {
  await tx
    .insert(vendorPlans)
    .values({ vendorId: input.vendorId, planId: input.planId, assignedBy: input.assignedBy, since: input.at });
}

export async function changeVendorPlan(
  tx: Tx,
  actor: Actor,
  input: {
    vendorId: string;
    planId: string;
    assignedBy: VendorPlanAssigner;
    reason: VendorPlanChangeReason;
    at: Date;
  },
): Promise<boolean> {
  const [current] = await tx
    .select({ planId: vendorPlans.planId })
    .from(vendorPlans)
    .where(eq(vendorPlans.vendorId, input.vendorId))
    .for("update");
  if (current?.planId === input.planId) {
    return false;
  }
  await tx
    .insert(vendorPlans)
    .values({ vendorId: input.vendorId, planId: input.planId, assignedBy: input.assignedBy, since: input.at })
    .onConflictDoUpdate({
      target: vendorPlans.vendorId,
      set: { planId: input.planId, assignedBy: input.assignedBy, since: input.at },
    });
  await tx.insert(vendorPlanChanges).values({
    id: newId("vpc_", input.at),
    vendorId: input.vendorId,
    fromPlanId: current?.planId ?? null,
    toPlanId: input.planId,
    reason: input.reason,
    actor: actor.type === "system" ? "system" : `${actor.type}:${actor.id}`,
    at: input.at,
  });
  await recordEvent(tx, actor, {
    action: "vendor.plan_changed",
    vendorId: input.vendorId,
    at: input.at,
    data: { fromPlanId: current?.planId ?? null, toPlanId: input.planId, reason: input.reason },
  });
  return true;
}

const planLimitsSchema = z.record(z.string(), z.number().int().nonnegative());

function periodStartSql(vendorId: AnyColumn, at: Date): SQL {
  const moment = at.toISOString();
  return sql`coalesce(
    (select ${vendorSubscriptions.currentPeriodStart} from ${vendorSubscriptions}
      where ${vendorSubscriptions.vendorId} = ${vendorId}
        and ${vendorSubscriptions.currentPeriodStart} <= ${moment}::timestamptz
        and ${vendorSubscriptions.currentPeriodEnd} > ${moment}::timestamptz),
    date_trunc('month', ${moment}::timestamptz at time zone 'UTC') at time zone 'UTC')`;
}

function inForceAt(at: Date): SQL {
  return and(
    lte(cloudPlanVersions.effectiveFrom, at),
    or(
      eq(cloudPlanVersions.applies, "immediate"),
      sql`${cloudPlanVersions.effectiveFrom} <= ${periodStartSql(vendorPlans.vendorId, at)}`,
    ),
  ) as SQL;
}

export function planQuotaSql(vendorId: AnyColumn, key: string, at: Date): SQL<number | null> {
  return sql<number | null>`(select (${cloudPlanVersions.quotas} ->> ${key})::integer
    from ${vendorPlans} join ${cloudPlanVersions} on ${cloudPlanVersions.planId} = ${vendorPlans.planId}
    where ${vendorPlans.vendorId} = ${vendorId} and ${inForceAt(at)}
    order by ${cloudPlanVersions.effectiveFrom} desc limit 1)`;
}

async function versionInForce(db: Db | Tx, vendorId: string, at: Date) {
  const [found] = await db
    .select({ version: cloudPlanVersions, planId: vendorPlans.planId, overLimitSince: vendorPlans.overLimitSince })
    .from(vendorPlans)
    .innerJoin(cloudPlanVersions, eq(cloudPlanVersions.planId, vendorPlans.planId))
    .where(and(eq(vendorPlans.vendorId, vendorId), inForceAt(at)))
    .orderBy(desc(cloudPlanVersions.effectiveFrom))
    .limit(1);
  return found ?? null;
}

export async function currentPlanVersionOf(db: Db | Tx, vendorId: string, at: Date) {
  const found = await versionInForce(db, vendorId, at);
  if (!found) {
    return null;
  }
  return {
    capabilities: new Set(found.version.capabilities),
    limits: planLimitsSchema.parse(found.version.limits),
  };
}

export async function planQuotaOf(db: Db | Tx, vendorId: string, key: string, at: Date): Promise<number | null> {
  const value = (await versionInForce(db, vendorId, at))?.version.quotas[key];
  return typeof value === "number" ? value : null;
}

export interface AppliedPlan {
  planId: string;
  maxActiveLicenses: number;
  maxProducts: number;
  maxUsers: number;
  maxDomains: number;
  customDomains: boolean;
  poweredBy: boolean;
  overLimitSince: Date | null;
}

export async function appliedPlanOf(db: Db | Tx, vendorId: string, at: Date): Promise<AppliedPlan | null> {
  const found = await versionInForce(db, vendorId, at);
  if (!found) {
    return null;
  }
  const { version } = found;
  return {
    planId: found.planId,
    maxActiveLicenses: version.maxActiveLicenses,
    maxProducts: version.maxProducts,
    maxUsers: version.maxUsers,
    maxDomains: version.maxDomains,
    customDomains: version.customDomains,
    poweredBy: version.poweredBy,
    overLimitSince: found.overLimitSince,
  };
}

export async function poweredBy(db: Db | Tx, vendorId: string, at: Date): Promise<boolean> {
  if ((await instanceSetting(db, "instance.profile")) !== "cloud") {
    return false;
  }
  return (await appliedPlanOf(db, vendorId, at))?.poweredBy ?? true;
}

export function poweredByLink(locale: Locale) {
  return { label: translate(locale, POWERED_BY), url: POWERED_BY_URL };
}
