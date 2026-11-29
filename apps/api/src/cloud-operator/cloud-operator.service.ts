import { z } from "@hono/zod-openapi";
import {
  EXISTING_SUBSCRIPTION_STATUSES,
  platformBillingSettings,
  vendorSubscriptions,
} from "@marquekey/db/cloud-billing";
import { cloudPlans, vendorPlanChanges, vendorPlans } from "@marquekey/db/cloud-plans";
import { supportAccessGrants, vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { domains } from "@marquekey/db/domains";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, gt, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { recordEvent, recordInstanceEvent } from "../audit/audit.service.ts";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import { planUsageOf } from "../cloud-plans/cloud-plans.limits.ts";
import { changeVendorPlan } from "../cloud-plans/cloud-plans.service.ts";
import { refreshActiveLicenses } from "../cloud-plans/cloud-plans.snapshot.ts";
import { startDekRotation } from "../enterprise/cloud/kek/kek.rotate.ts";
import type { Actor, Deps, Session, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { firstPaidAtExpression, paidLicenseCondition } from "../reports/reports.paid.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import { resetSecondFactor } from "../two-factors/two-factors.service.ts";

const CONSOLE_EVENT_ACTIONS = [
  "billing.double_checkout",
  "billing.charge_refunded",
  "billing.charge_disputed",
  "billing.subscription_unmatched",
  "operator.action",
  "support_access.requested",
  "support_access.approved",
  "support_access.viewed",
  "support_access.revoked",
  "vendor.suspended",
  "vendor.unsuspended",
  "vendor.plan_changed",
] as const;

const VENDORS_ORDER = { sort: vendors.createdAt, id: vendors.id, direction: "desc" } as const;
const EVENTS_ORDER = { sort: events.at, id: events.id, direction: "desc" } as const;

function vendorNotFound() {
  return new AppError("not_found", defineMessage("this vendor does not exist"));
}

async function stripeBaseOf(deps: Deps): Promise<string> {
  const [settings] = await deps.db.select({ livemode: platformBillingSettings.livemode }).from(platformBillingSettings);
  return settings?.livemode === false ? "https://dashboard.stripe.com/test" : "https://dashboard.stripe.com";
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

function summaryRow(
  row: {
    id: string;
    name: string;
    slug: string;
    status: string;
    createdAt: Date;
    planKey: string | null;
    planName: string | null;
    planKind: string | null;
    activeLicenses: number | null;
    subscriptionStatus: string | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean | null;
    suspendedReason: string | null;
  },
  stripeBase: string,
) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    plan:
      row.planKey === null
        ? null
        : { planKey: row.planKey, name: row.planName ?? row.planKey, kind: row.planKind ?? "standard" },
    activeLicenses: row.activeLicenses ?? 0,
    suspension: row.suspendedReason,
    subscription:
      row.stripeCustomerId === null
        ? null
        : {
            status: row.subscriptionStatus ?? "incomplete_expired",
            currentPeriodEnd: iso(row.currentPeriodEnd),
            cancelAtPeriodEnd: row.cancelAtPeriodEnd ?? false,
            customerUrl: `${stripeBase}/customers/${row.stripeCustomerId}`,
            subscriptionUrl:
              row.stripeSubscriptionId === null ? null : `${stripeBase}/subscriptions/${row.stripeSubscriptionId}`,
          },
  };
}

const latestSnapshot = sql<number | null>`(
  select s.active_licenses from active_license_snapshots s
  where s.vendor_id = ${vendors.id} and s.product_id is null
  order by s.day desc limit 1)`;

const summarySelect = {
  id: vendors.id,
  name: vendors.name,
  slug: vendors.slug,
  status: vendors.status,
  createdAt: vendors.createdAt,
  planKey: cloudPlans.key,
  planName: cloudPlans.name,
  planKind: cloudPlans.kind,
  activeLicenses: latestSnapshot,
  subscriptionStatus: vendorSubscriptions.status,
  stripeCustomerId: vendorSubscriptions.stripeCustomerId,
  stripeSubscriptionId: vendorSubscriptions.stripeSubscriptionId,
  currentPeriodEnd: vendorSubscriptions.currentPeriodEnd,
  cancelAtPeriodEnd: vendorSubscriptions.cancelAtPeriodEnd,
  suspendedReason: vendorSuspensions.reason,
};

function summaryQuery(deps: Deps) {
  return deps.db
    .select(summarySelect)
    .from(vendors)
    .leftJoin(vendorPlans, eq(vendorPlans.vendorId, vendors.id))
    .leftJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .leftJoin(vendorSubscriptions, eq(vendorSubscriptions.vendorId, vendors.id))
    .leftJoin(vendorSuspensions, eq(vendorSuspensions.vendorId, vendors.id));
}

export async function listConsoleVendors(deps: Deps, request: PageRequest & { q?: string | undefined }) {
  await assertCloud(deps);
  const window = await pageWindow(deps.db, request, "ven_");
  const text = request.q?.trim();
  const pattern = text ? `%${text.replaceAll(/[\\%_]/g, "\\$&")}%` : null;
  const rows = await summaryQuery(deps)
    .where(
      and(
        pattern === null ? undefined : or(ilike(vendors.name, pattern), ilike(vendors.slug, pattern)),
        afterPosition(window, VENDORS_ORDER),
      ),
    )
    .orderBy(...orderOf(VENDORS_ORDER))
    .limit(window.limit + 1);
  const base = await stripeBaseOf(deps);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => summaryRow(row, base),
  );
}

export async function listConsolePlans(deps: Deps) {
  await assertCloud(deps);
  const rows = await deps.db
    .select({ id: cloudPlans.id, planKey: cloudPlans.key, name: cloudPlans.name, kind: cloudPlans.kind })
    .from(cloudPlans)
    .where(isNull(cloudPlans.archivedAt))
    .orderBy(cloudPlans.position, cloudPlans.key);
  return { data: rows };
}

export async function getConsoleVendor(deps: Deps, vendorId: string) {
  await assertCloud(deps);
  const [row] = await summaryQuery(deps).where(eq(vendors.id, vendorId));
  if (!row) {
    throw vendorNotFound();
  }
  const scoped = await withVendor(deps, vendorId);
  const now = deps.now();
  const usage = await planUsageOf(scoped.db, vendorId, now);
  const owners = await deps.db
    .select({ userId: users.id, email: users.email, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.role, "owner")))
    .orderBy(users.email);
  const members = await deps.db
    .select({
      userId: users.id,
      email: users.email,
      role: memberships.role,
      isInstanceOperator: users.isInstanceOperator,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.vendorId, vendorId))
    .orderBy(users.email);
  const keys = await deps.db
    .select({ version: vendorKek.version, status: vendorKek.status, createdAt: vendorKek.createdAt })
    .from(vendorKek)
    .where(eq(vendorKek.vendorId, vendorId))
    .orderBy(desc(vendorKek.version));
  const changes = await deps.db
    .select()
    .from(vendorPlanChanges)
    .where(eq(vendorPlanChanges.vendorId, vendorId))
    .orderBy(desc(vendorPlanChanges.at), desc(vendorPlanChanges.id))
    .limit(10);
  const [suspension] = await deps.db.select().from(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId));
  const [assignment] = await deps.db.select().from(vendorPlans).where(eq(vendorPlans.vendorId, vendorId));
  const [open] = await deps.db
    .select({ id: supportAccessGrants.id })
    .from(supportAccessGrants)
    .where(
      and(
        eq(supportAccessGrants.vendorId, vendorId),
        isNull(supportAccessGrants.revokedAt),
        gt(supportAccessGrants.expiresAt, now),
      ),
    );
  return {
    ...summaryRow(row, await stripeBaseOf(deps)),
    assignedBy: assignment?.assignedBy ?? null,
    overLimitSince: iso(assignment?.overLimitSince ?? null),
    usage,
    owners,
    members,
    keys: keys.map((key) => ({ ...key, createdAt: key.createdAt.toISOString() })),
    planChanges: changes.map((change) => ({
      id: change.id,
      fromPlanId: change.fromPlanId,
      toPlanId: change.toPlanId,
      reason: change.reason,
      actor: change.actor,
      at: change.at.toISOString(),
    })),
    suspensionDetail: suspension
      ? {
          reason: suspension.reason,
          note: suspension.note,
          blockInstances: suspension.blockInstances,
          at: suspension.at.toISOString(),
        }
      : null,
    openSupportAccessId: open?.id ?? null,
  };
}

export async function listConsoleEvents(deps: Deps, vendorId: string, request: PageRequest) {
  await assertCloud(deps);
  const [vendor] = await deps.db.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, vendorId));
  if (!vendor) {
    throw vendorNotFound();
  }
  const window = await pageWindow(deps.db, request, "evt_");
  const rows = await deps.db
    .select({
      id: events.id,
      at: events.at,
      action: events.action,
      actorType: events.actorType,
      actorId: events.actorId,
      data: events.data,
    })
    .from(events)
    .where(
      and(
        eq(events.vendorId, vendorId),
        inArray(events.action, [...CONSOLE_EVENT_ACTIONS]),
        afterPosition(window, EVENTS_ORDER),
      ),
    )
    .orderBy(...orderOf(EVENTS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.at, id: row.id }),
    (row) => ({ ...row, at: row.at.toISOString() }),
  );
}

async function recordOperatorAction(
  tx: Tx,
  actor: Actor,
  vendorId: string,
  at: Date,
  vendorName: string,
  action: string,
  data: Record<string, unknown>,
  notice: "plan_assigned" | "second_factor_reset" | "key_rotation",
) {
  const payload = { action, vendorId, ...data };
  await recordEvent(tx, actor, { action: "operator.action", vendorId, at, data: payload });
  await recordInstanceEvent(tx, actor, "operator.action", at, payload);
  await emitNotice(tx, {
    type: "vendor.operator_action",
    vendorId,
    resellerId: null,
    mode: null,
    severity: "warning",
    subject: { type: "vendor", ref: vendorId, name: vendorName },
    dedupeKey: `vendor.operator_action:${action}:${at.toISOString()}:${JSON.stringify(data)}`,
    data: { action: notice },
    at,
  });
}

async function liveVendor(tx: Tx, vendorId: string) {
  const [vendor] = await tx
    .select({ name: vendors.name, status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor || vendor.status === "deleted") {
    throw vendorNotFound();
  }
  return vendor;
}

export async function assignConsolePlan(deps: Deps, session: Session, vendorId: string, planKey: string) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const scoped = await withVendor(deps, vendorId);
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  const changed = await scoped.db.transaction(async (tx) => {
    const vendor = await liveVendor(tx, vendorId);
    const [plan] = await tx
      .select({ id: cloudPlans.id, kind: cloudPlans.kind })
      .from(cloudPlans)
      .where(and(eq(cloudPlans.key, planKey), isNull(cloudPlans.archivedAt)));
    if (!plan) {
      throw new AppError("not_found", defineMessage("this plan does not exist"));
    }
    const [subscription] = await tx
      .select({ status: vendorSubscriptions.status, id: vendorSubscriptions.stripeSubscriptionId })
      .from(vendorSubscriptions)
      .where(eq(vendorSubscriptions.vendorId, vendorId));
    const existsInStripe = subscription?.id != null && EXISTING_SUBSCRIPTION_STATUSES.includes(subscription.status);
    if (plan.kind === "standard" && existsInStripe) {
      throw new AppError(
        "subscription_exists",
        defineMessage("this vendor pays a subscription; only a custom or internal plan can be assigned"),
      );
    }
    const isChanged = await changeVendorPlan(tx, actor, {
      vendorId,
      planId: plan.id,
      assignedBy: "operator",
      reason: "operator",
      at,
    });
    if (isChanged) {
      await recordOperatorAction(
        tx,
        actor,
        vendorId,
        at,
        vendor.name,
        "vendor.assign_plan",
        { planKey },
        "plan_assigned",
      );
    }
    return isChanged;
  });
  if (changed) {
    await refreshActiveLicenses(deps, vendorId);
  }
  return getConsoleVendor(deps, vendorId);
}

export async function rotateConsoleKey(deps: Deps, session: Session, vendorId: string) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const [vendor] = await deps.db
    .select({ name: vendors.name, status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  if (!vendor || vendor.status === "deleted") {
    throw vendorNotFound();
  }
  const started = await startDekRotation(deps, vendorId);
  if (started === "missing") {
    throw new AppError("not_found", defineMessage("this vendor has no active data key"));
  }
  if (started === "in_progress") {
    throw new AppError(
      "key_rotation_in_progress",
      defineMessage("a rotation of the data key of this vendor is already running"),
    );
  }
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  await deps.db.transaction((tx) =>
    recordOperatorAction(tx, actor, vendorId, at, vendor.name, "vendor.rotate_key", started, "key_rotation"),
  );
  return started;
}

export async function resetConsoleSecondFactor(deps: Deps, session: Session, vendorId: string, userId: string) {
  await assertCloud(deps);
  await assertOperatorReauthenticated(deps, session);
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  return deps.db.transaction(async (tx) => {
    await liveVendor(tx, vendorId);
    const [member] = await tx
      .select({ email: users.email, isInstanceOperator: users.isInstanceOperator })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, userId)));
    if (!member) {
      throw new AppError("not_found", defineMessage("this user is not a member of the vendor"));
    }
    if (member.isInstanceOperator) {
      throw new AppError(
        "forbidden",
        defineMessage("the second factor of an operator of the instance is reset from the server command line"),
      );
    }
    const result = await resetSecondFactor({ ...deps, db: tx }, member.email);
    const memberOf = await tx
      .select({ id: vendors.id, name: vendors.name })
      .from(memberships)
      .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
      .where(and(eq(memberships.userId, userId), ne(vendors.status, "deleted")));
    for (const vendor of memberOf) {
      const scoped = await withVendor({ ...deps, db: tx }, vendor.id);
      await recordOperatorAction(
        scoped.db as Tx,
        actor,
        vendor.id,
        at,
        vendor.name,
        "user.reset_second_factor",
        { userId },
        "second_factor_reset",
      );
    }
    return result;
  });
}

export const PaidVendorSchema = z.object({
  vendorId: z.string(),
  name: z.string(),
  domain: z.string().nullable(),
  firstPaidAt: z.string(),
});

export const PaidVendorsSchema = z
  .object({ count: z.number().int(), data: z.array(PaidVendorSchema) })
  .openapi("OperatorPaidVendors");

export async function listPaidLiveVendors(deps: Deps): Promise<z.infer<typeof PaidVendorsSchema>> {
  await assertCloud(deps);
  const candidates = await deps.db
    .select({ id: vendors.id, name: vendors.name })
    .from(vendors)
    .where(
      and(
        ne(vendors.status, "deleted"),
        sql`not exists (
          select 1 from ${memberships}
          join ${users} on ${users.id} = ${memberships.userId}
          where ${memberships.vendorId} = ${vendors.id}
            and ${memberships.role} = 'owner'
            and ${users.isInstanceOperator})`,
      ),
    );
  const data: z.infer<typeof PaidVendorSchema>[] = [];
  for (const candidate of candidates) {
    const scoped = await withVendor(deps, candidate.id);
    const [first] = await scoped.db
      .select({
        firstPaidAt: sql<string | null>`min(${firstPaidAtExpression})`.mapWith((value) =>
          value === null ? null : new Date(value).toISOString(),
        ),
        domain: sql<string | null>`(
          select ${domains.hostname} from ${domains}
          where ${domains.vendorId} = ${licenses.vendorId} and ${isNotNull(domains.verifiedAt)}
          order by ${domains.createdAt}, ${domains.id} limit 1)`,
      })
      .from(licenses)
      .where(and(eq(licenses.vendorId, candidate.id), eq(licenses.mode, "live"), paidLicenseCondition))
      .groupBy(licenses.vendorId);
    if (first?.firstPaidAt) {
      data.push({ vendorId: candidate.id, name: candidate.name, domain: first.domain, firstPaidAt: first.firstPaidAt });
    }
  }
  data.sort((a, b) => a.firstPaidAt.localeCompare(b.firstPaidAt) || a.vendorId.localeCompare(b.vendorId));
  return { count: data.length, data };
}
