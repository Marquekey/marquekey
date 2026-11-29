import { cloudPlans, cloudPlanVersions, vendorPlans } from "@marquekey/db/cloud-plans";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { lowersAnyInForce, versionsStillInForce } from "@marquekey/platform/cloud-plans/cloud-plans.contract";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, asc, count, desc, eq, gt, isNotNull, lte, max, ne } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Deps, Session, Tx } from "../infra/context.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import { PLAN_QUOTA_KEYS, type PlanVersionInput } from "./cloud-plans.schemas.ts";
import { BASE_CAPABILITIES, DEV_PLAN_KEY, PLAN_CAPABILITIES, PLAN_LIMIT_KEYS } from "./cloud-plans.service.ts";
import { refreshActiveLicenses } from "./cloud-plans.snapshot.ts";

type VersionRow = typeof cloudPlanVersions.$inferSelect;

const PLAN_NOT_FOUND = defineMessage("this plan does not exist");

async function assertCloud(deps: Pick<Deps, "db">) {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    throw notFound("route");
  }
}

function versionView(row: VersionRow, now: Date) {
  return {
    id: row.id,
    maxActiveLicenses: row.maxActiveLicenses,
    maxProducts: row.maxProducts,
    maxUsers: row.maxUsers,
    maxDomains: row.maxDomains,
    capabilities: [...row.capabilities].sort(),
    limits: row.limits,
    quotas: row.quotas,
    poweredBy: row.poweredBy,
    customDomains: row.customDomains,
    applies: row.applies,
    effectiveFrom: row.effectiveFrom.toISOString(),
    announcedAt: row.announcedAt?.toISOString() ?? null,
    isPending: row.effectiveFrom > now,
  };
}

export async function listPlanCatalog(deps: Deps) {
  await assertCloud(deps);
  const now = deps.now();
  const plans = await deps.db.select().from(cloudPlans).orderBy(asc(cloudPlans.position), asc(cloudPlans.key));
  const versions = await deps.db
    .select()
    .from(cloudPlanVersions)
    .orderBy(desc(cloudPlanVersions.effectiveFrom), desc(cloudPlanVersions.id));
  const assigned = await deps.db
    .select({ planId: vendorPlans.planId, total: count() })
    .from(vendorPlans)
    .innerJoin(vendors, eq(vendors.id, vendorPlans.vendorId))
    .where(ne(vendors.status, "deleted"))
    .groupBy(vendorPlans.planId);
  return {
    capabilities: [...PLAN_CAPABILITIES].sort(),
    limitKeys: [...PLAN_LIMIT_KEYS].sort(),
    quotaKeys: PLAN_QUOTA_KEYS,
    noticeDays: await instanceSetting(deps.db, "billing.planEdit.noticeDays"),
    data: plans.map((plan) => ({
      id: plan.id,
      planKey: plan.key,
      name: plan.name,
      kind: plan.kind,
      isPublic: plan.public,
      isSelfService: plan.selfService,
      archivedAt: plan.archivedAt?.toISOString() ?? null,
      vendors: assigned.find((row) => row.planId === plan.id)?.total ?? 0,
      versions: versions.filter((version) => version.planId === plan.id).map((version) => versionView(version, now)),
    })),
  };
}

async function lockedPlan(tx: Tx, planId: string) {
  const [plan] = await tx.select().from(cloudPlans).where(eq(cloudPlans.id, planId)).for("update");
  if (!plan) {
    throw new AppError("not_found", PLAN_NOT_FOUND);
  }
  return plan;
}

async function baselineVersion(tx: Tx, planId: string, now: Date): Promise<VersionRow> {
  const [version] = await tx
    .select()
    .from(cloudPlanVersions)
    .where(and(eq(cloudPlanVersions.planId, planId), lte(cloudPlanVersions.effectiveFrom, now)))
    .orderBy(desc(cloudPlanVersions.effectiveFrom))
    .limit(1);
  if (!version) {
    throw new AppError("not_found", defineMessage("this plan has no version in force"));
  }
  return version;
}

export async function createCustomPlan(
  deps: Deps,
  session: Session,
  input: { copyFromPlanId: string; planKey: string; name: string },
) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const now = deps.now();
  const planId = newId("cpl_", now);
  await deps.db
    .transaction(async (tx) => {
      const source = await lockedPlan(tx, input.copyFromPlanId);
      if (source.archivedAt !== null) {
        throw new AppError("invalid_transition", defineMessage("an archived plan cannot be copied"));
      }
      const version = await baselineVersion(tx, source.id, now);
      const [last] = await tx.select({ position: max(cloudPlans.position) }).from(cloudPlans);
      await tx.insert(cloudPlans).values({
        id: planId,
        key: input.planKey,
        kind: "custom",
        name: input.name,
        public: false,
        selfService: false,
        supportLevel: source.supportLevel,
        sla: source.sla,
        position: (last?.position ?? 0) + 1,
        createdAt: now,
      });
      await tx.insert(cloudPlanVersions).values({
        ...version,
        id: newId("cpv_", now),
        planId,
        applies: "immediate",
        effectiveFrom: now,
        announcedAt: null,
        createdBy: session.userId,
        createdAt: now,
      });
      await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.plan_created", now, {
        planId,
        planKey: input.planKey,
        copiedFromPlanId: source.id,
      });
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "plan_exists",
          defineMessage("a plan with the key {planKey} already exists"),
          {
            planKey: input.planKey,
          },
          { setting: "planKey" },
        );
      }
      throw error;
    });
  return planOf(deps, planId);
}

async function planOf(deps: Deps, planId: string) {
  const catalog = await listPlanCatalog(deps);
  const plan = catalog.data.find((candidate) => candidate.id === planId);
  if (!plan) {
    throw new AppError("not_found", PLAN_NOT_FOUND);
  }
  return plan;
}

async function loadVersionsInForce(tx: Tx, planId: string, now: Date): Promise<VersionRow[]> {
  const started = await tx
    .select()
    .from(cloudPlanVersions)
    .where(and(eq(cloudPlanVersions.planId, planId), lte(cloudPlanVersions.effectiveFrom, now)))
    .orderBy(desc(cloudPlanVersions.effectiveFrom));
  const inForce = versionsStillInForce(started, now);
  if (inForce.length === 0) {
    throw new AppError("not_found", defineMessage("this plan has no version in force"));
  }
  return inForce;
}

function assertVersionInput(input: PlanVersionInput) {
  const unknownCapability = input.capabilities.find((capability) => !PLAN_CAPABILITIES.includes(capability));
  if (unknownCapability !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("capabilities: {capability} is not a capability of a vendor"),
      {
        capability: unknownCapability,
      },
      { setting: "capabilities" },
    );
  }
  const missingBase = BASE_CAPABILITIES.find((capability) => !input.capabilities.includes(capability));
  if (missingBase !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("capabilities: every cloud plan keeps {capability}"),
      {
        capability: missingBase,
      },
      { setting: "capabilities" },
    );
  }
  const unknownLimit = Object.keys(input.limits).find((key) => !PLAN_LIMIT_KEYS.includes(key));
  if (unknownLimit !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("limits: {key} is not a limit of a capability"),
      {
        key: unknownLimit,
      },
      { setting: "limits" },
    );
  }
}

export async function createPlanVersion(deps: Deps, session: Session, planId: string, input: PlanVersionInput) {
  await assertCloud(deps);
  assertVersionInput(input);
  await assertOperatorReauthenticated(deps, session);
  const now = deps.now();
  const noticeDays = await instanceSetting(deps.db, "billing.planEdit.noticeDays");
  const overLimit = await deps.db.transaction(async (tx) => {
    const plan = await lockedPlan(tx, planId);
    await tx
      .delete(cloudPlanVersions)
      .where(and(eq(cloudPlanVersions.planId, planId), gt(cloudPlanVersions.effectiveFrom, now)));
    const isNextPeriod = lowersAnyInForce(await loadVersionsInForce(tx, planId, now), input);
    const effectiveFrom = isNextPeriod ? addDays(now, noticeDays) : now;
    const versionId = newId("cpv_", now);
    await tx.insert(cloudPlanVersions).values({
      id: versionId,
      planId,
      ...input,
      applies: isNextPeriod ? "next_period" : "immediate",
      effectiveFrom,
      announcedAt: isNextPeriod ? now : null,
      createdBy: session.userId,
      createdAt: now,
    });
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.plan_version_created", now, {
      planId,
      versionId,
      applies: isNextPeriod ? "next_period" : "immediate",
      effectiveFrom: effectiveFrom.toISOString(),
    });
    if (!isNextPeriod) {
      return tx
        .select({ id: vendorPlans.vendorId })
        .from(vendorPlans)
        .innerJoin(vendors, eq(vendors.id, vendorPlans.vendorId))
        .where(
          and(eq(vendorPlans.planId, planId), ne(vendors.status, "deleted"), isNotNull(vendorPlans.overLimitSince)),
        );
    }
    const affected = await tx
      .select({ id: vendors.id, name: vendors.name })
      .from(vendorPlans)
      .innerJoin(vendors, eq(vendors.id, vendorPlans.vendorId))
      .where(and(eq(vendorPlans.planId, planId), ne(vendors.status, "deleted")));
    for (const vendor of affected) {
      await emitNotice(tx, {
        type: "vendor.plan_edited",
        vendorId: vendor.id,
        resellerId: null,
        mode: null,
        severity: "warning",
        subject: { type: "vendor", ref: vendor.id, name: vendor.name },
        dedupeKey: `vendor.plan_edited:${versionId}`,
        data: { planName: plan.name, effectiveFrom: effectiveFrom.toISOString() },
        at: now,
      });
    }
    return [];
  });
  for (const vendor of overLimit) {
    await refreshActiveLicenses(deps, vendor.id);
  }
  return planOf(deps, planId);
}

export async function archivePlan(deps: Deps, session: Session, planId: string) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const plan = await lockedPlan(tx, planId);
    if (plan.key === DEV_PLAN_KEY || plan.kind === "internal") {
      throw new AppError(
        "invalid_transition",
        defineMessage("the {planKey} plan is needed by sign-ups, dunning or the operator and cannot be archived"),
        { planKey: plan.key },
      );
    }
    if (plan.archivedAt !== null) {
      return;
    }
    await tx.update(cloudPlans).set({ archivedAt: now }).where(eq(cloudPlans.id, planId));
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "billing.plan_archived", now, {
      planId,
      planKey: plan.key,
    });
  });
  return planOf(deps, planId);
}
