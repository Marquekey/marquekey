import { cloudPlansV1Schema } from "@marquekey/contracts/public";
import { cloudPlanPrices, cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import {
  activeLicenseSnapshots,
  type OPERATOR_COST_COMPONENTS,
  operatorCostSnapshots,
} from "@marquekey/db/cloud-usage";
import { daysBefore } from "@marquekey/platform/time";
import { and, asc, desc, eq, gte, isNull, lte } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import type { Deps, Session } from "../infra/context.ts";
import { instanceSetting } from "../infra/settings.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import measured from "./cloud-costs.measured.json" with { type: "json" };
import {
  ASSUMPTIONS,
  CostReport,
  type PlanCostInput,
  type PlanMargin,
  planMargin,
  totalCents,
} from "./cloud-costs.model.ts";

const REPORT = CostReport.parse(measured);
const USD = "usd";
const MONTH = "month";

export function costReport(): CostReport {
  return REPORT;
}

async function currentTerms(deps: Deps, onlyPublic: boolean) {
  const now = deps.now();
  const plans = await deps.db
    .select()
    .from(cloudPlans)
    .where(and(isNull(cloudPlans.archivedAt), onlyPublic ? eq(cloudPlans.public, true) : undefined))
    .orderBy(asc(cloudPlans.position), asc(cloudPlans.key));
  const result = [];
  for (const plan of plans) {
    const [version] = await deps.db
      .select()
      .from(cloudPlanVersions)
      .where(and(eq(cloudPlanVersions.planId, plan.id), lte(cloudPlanVersions.effectiveFrom, now)))
      .orderBy(desc(cloudPlanVersions.effectiveFrom))
      .limit(1);
    if (!version) {
      continue;
    }
    const prices = await deps.db
      .select()
      .from(cloudPlanPrices)
      .where(and(eq(cloudPlanPrices.planId, plan.id), eq(cloudPlanPrices.active, true)))
      .orderBy(asc(cloudPlanPrices.interval), asc(cloudPlanPrices.currency));
    result.push({ plan, version, prices });
  }
  return result;
}

export async function listPublicPlans(deps: Deps) {
  await assertCloud(deps);
  const terms = await currentTerms(deps, true);
  return cloudPlansV1Schema.parse({
    measuredAt: REPORT.generatedAt,
    data: terms.map(({ plan, version, prices }) => ({
      planKey: plan.key,
      name: plan.name,
      isSelfService: plan.selfService,
      supportLevel: plan.supportLevel,
      sla: plan.sla,
      limits: {
        activeLicenses: version.maxActiveLicenses,
        products: version.maxProducts,
        users: version.maxUsers,
        domains: version.maxDomains,
      },
      capabilities: [...version.capabilities].sort(),
      poweredBy: version.poweredBy,
      customDomains: version.customDomains,
      prices: prices.map((price) => ({ interval: price.interval, currency: price.currency, amount: price.amount })),
    })),
  });
}

async function planInputs(deps: Deps): Promise<PlanCostInput[]> {
  const terms = await currentTerms(deps, false);
  return terms.map(({ plan, version, prices }) => ({
    key: plan.key,
    name: plan.name,
    maxActiveLicenses: version.maxActiveLicenses,
    monthlyCents: prices.find((price) => price.interval === MONTH && price.currency === USD)?.amount ?? null,
  }));
}

export async function planMargins(deps: Deps): Promise<PlanMargin[]> {
  return (await planInputs(deps)).map((plan) => planMargin(plan, REPORT.costPerThousandCents, ASSUMPTIONS));
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function realCost(deps: Deps) {
  const now = deps.now();
  const windowDays = await instanceSetting(deps.db, "cloud.costs.snapshotWindowDays");
  const from = dayOf(daysBefore(now, windowDays - 1));
  const rows = await deps.db
    .select()
    .from(operatorCostSnapshots)
    .where(gte(operatorCostSnapshots.day, from))
    .orderBy(desc(operatorCostSnapshots.day), asc(operatorCostSnapshots.component));
  const active = await deps.db
    .select({ day: activeLicenseSnapshots.day, activeLicenses: activeLicenseSnapshots.activeLicenses })
    .from(activeLicenseSnapshots)
    .where(and(gte(activeLicenseSnapshots.day, from), isNull(activeLicenseSnapshots.productId)));
  const activeByDay = new Map<string, number>();
  for (const row of active) {
    activeByDay.set(row.day, (activeByDay.get(row.day) ?? 0) + row.activeLicenses);
  }
  const costByDay = new Map<string, number>();
  for (const row of rows) {
    costByDay.set(row.day, (costByDay.get(row.day) ?? 0) + row.amountCents);
  }
  const days = [...costByDay.keys()];
  const measuredDays = days.filter((day) => (activeByDay.get(day) ?? 0) > 0);
  let centsPerThousandPerMonth: number | null = null;
  if (measuredDays.length > 0) {
    const perThousandPerDay =
      measuredDays.reduce((sum, day) => sum + (costByDay.get(day) ?? 0) / ((activeByDay.get(day) ?? 1) / 1000), 0) /
      measuredDays.length;
    centsPerThousandPerMonth = perThousandPerDay * ASSUMPTIONS.daysPerMonth;
  }
  return {
    snapshots: rows.map((row) => ({
      day: row.day,
      component: row.component,
      amountCents: row.amountCents,
      units: row.units,
      source: row.source,
    })),
    centsPerThousandPerMonth,
    days: days.length,
  };
}

export async function getCostConsole(deps: Deps) {
  await assertCloud(deps);
  const margins = await planMargins(deps);
  const real = await realCost(deps);
  return {
    report: {
      generatedAt: REPORT.generatedAt,
      assumptionsAsOf: REPORT.assumptionsAsOf,
      referenceLicenses: REPORT.referenceLicenses,
      costPerThousandCents: REPORT.costPerThousandCents,
      totalPerThousandCents: totalCents(REPORT.costPerThousandCents),
      scales: REPORT.scales.map((scale) => ({
        licenses: scale.licenses,
        isMeasured: scale.isMeasured,
        estimatedFrom: scale.estimatedFrom,
      })),
    },
    minMultiple: ASSUMPTIONS.marginRule.minMultiple.value,
    plans: margins.map((margin) => ({
      planKey: margin.key,
      name: margin.name,
      maxActiveLicenses: margin.maxActiveLicenses,
      priceCents: margin.priceCents,
      infrastructureCents: margin.infrastructureCents,
      stripeFeeCents: margin.stripeFeeCents,
      totalCostCents: margin.totalCostCents,
      multiple: margin.multiple === null || !Number.isFinite(margin.multiple) ? null : margin.multiple,
      meetsRule: margin.meetsRule,
    })),
    real,
  };
}

export interface CostSnapshotInput {
  day: string;
  entries: {
    component: (typeof OPERATOR_COST_COMPONENTS)[number];
    amountCents: number;
    units: Record<string, number>;
    source: string;
  }[];
}

export async function saveCostSnapshots(deps: Deps, session: Session, input: CostSnapshotInput) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    for (const entry of input.entries) {
      await tx
        .insert(operatorCostSnapshots)
        .values({ day: input.day, ...entry })
        .onConflictDoUpdate({
          target: [operatorCostSnapshots.day, operatorCostSnapshots.component],
          set: { amountCents: entry.amountCents, units: entry.units, source: entry.source },
        });
    }
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "cost_snapshots.saved", at, {
      day: input.day,
      components: input.entries.map((entry) => entry.component),
    });
  });
  return getCostConsole(deps);
}
