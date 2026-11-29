import type { Db } from "@marquekey/db";
import { vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { vendorPlanChanges, vendorPlans } from "@marquekey/db/cloud-plans";
import { type SuspensionReason, vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { type VendorStatus, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { addDays } from "@marquekey/platform/time";
import { and, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { recordEvent, recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Session, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { vendorHostDomain } from "../infra/host-routing.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";

export type BillingStatus = "active" | "read_only" | "restricted";

const BILLING_STATUSES: readonly VendorStatus[] = ["active", "read_only", "restricted"];
const DUNNING_SUBSCRIPTION_STATUSES: readonly string[] = ["past_due", "unpaid"];
const CONFIGURATION_PERMISSIONS: ReadonlySet<string> = new Set([
  "products:manage",
  "product_hosts:manage",
  "metadata_schemas:manage",
  "catalog:manage",
  "plans:manage",
  "brands:manage",
  "domains:manage",
  "webhooks:manage",
  "api_keys:manage",
  "users:manage",
]);
const READ_ONLY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);
const SUSPENDED_OWNER_PERMISSIONS: ReadonlySet<string> = new Set(["exports:read", "exports:manage", "vendor:delete"]);
const FROZEN_WHILE_MOVING: ReadonlySet<string> = new Set([
  "licenses:manage",
  "licenses:operate",
  "customers:manage",
  "plans:manage",
  "catalog:manage",
  "store:manage",
  "payment_links:manage",
  "imports:manage",
]);
const SYSTEM: Actor = { type: "system" };

type Standing = "past_due" | "read_only" | "restricted" | "suspended";

export interface DunningDays {
  readOnlyAfterDays: number;
  cancelAfterDays: number;
  isMisconfigured: boolean;
}

export async function dunningDaysOf(db: Db | Tx): Promise<DunningDays> {
  const settings = await readSettings(db, ["billing.dunning.readOnlyAfterDays", "billing.dunning.cancelAfterDays"]);
  const readOnlyAfterDays = settings["billing.dunning.readOnlyAfterDays"];
  const configured = settings["billing.dunning.cancelAfterDays"];
  const isMisconfigured = configured <= readOnlyAfterDays;
  return {
    readOnlyAfterDays,
    cancelAfterDays: isMisconfigured ? readOnlyAfterDays + 1 : configured,
    isMisconfigured,
  };
}

async function isCloud(db: Db | Tx) {
  return (await instanceSetting(db, "instance.profile")) === "cloud";
}

async function suspensionOf(db: Db | Tx, vendorId: string) {
  const [row] = await db.select().from(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId));
  if (!row || !(await isCloud(db))) {
    return null;
  }
  return row;
}

async function billingStatusOf(db: Db | Tx, vendorId: string, now: Date): Promise<BillingStatus> {
  const [row] = await db
    .select({
      subscriptionStatus: vendorSubscriptions.status,
      pastDueSince: vendorSubscriptions.pastDueSince,
      overLimitSince: vendorPlans.overLimitSince,
    })
    .from(vendors)
    .leftJoin(vendorSubscriptions, eq(vendorSubscriptions.vendorId, vendors.id))
    .leftJoin(vendorPlans, eq(vendorPlans.vendorId, vendors.id))
    .where(eq(vendors.id, vendorId));
  if (!row) {
    return "active";
  }
  if (row.overLimitSince !== null) {
    const [last] = await db
      .select({ reason: vendorPlanChanges.reason })
      .from(vendorPlanChanges)
      .where(eq(vendorPlanChanges.vendorId, vendorId))
      .orderBy(desc(vendorPlanChanges.at), desc(vendorPlanChanges.id))
      .limit(1);
    if (last?.reason === "dunning") {
      return "restricted";
    }
  }
  if (row.pastDueSince === null || !DUNNING_SUBSCRIPTION_STATUSES.includes(row.subscriptionStatus ?? "")) {
    return "active";
  }
  const { readOnlyAfterDays } = await dunningDaysOf(db);
  return now >= addDays(row.pastDueSince, readOnlyAfterDays) ? "read_only" : "active";
}

export async function emitStandingNotice(tx: Tx, vendorId: string, state: Standing, at: Date) {
  const [found] = await tx
    .select({ name: vendors.name, pastDueSince: vendorSubscriptions.pastDueSince })
    .from(vendors)
    .leftJoin(vendorSubscriptions, eq(vendorSubscriptions.vendorId, vendors.id))
    .where(eq(vendors.id, vendorId));
  if (!found) {
    return;
  }
  const isDunning = (state === "past_due" || state === "read_only") && found.pastDueSince !== null;
  const days = isDunning ? await dunningDaysOf(tx) : null;
  const since = isDunning && found.pastDueSince ? found.pastDueSince : at;
  await emitNotice(tx, {
    type: "vendor.standing",
    vendorId,
    resellerId: null,
    mode: null,
    severity: state === "past_due" ? "warning" : "critical",
    subject: { type: "vendor", ref: vendorId, name: found.name },
    dedupeKey: `vendor.standing:${state}:${since.toISOString()}`,
    data: {
      state,
      readOnlyAt: days ? addDays(since, days.readOnlyAfterDays).toISOString() : null,
      cancelAt: days ? addDays(since, days.cancelAfterDays).toISOString() : null,
    },
    at,
  });
}

async function writeStatus(tx: Tx, vendorId: string, from: VendorStatus, to: BillingStatus, at: Date) {
  await tx.update(vendors).set({ status: to }).where(eq(vendors.id, vendorId));
  if (to === "active") {
    await recordEvent(tx, SYSTEM, { action: "vendor.reactivated", vendorId, at, data: { from } });
    return;
  }
  if (to === "restricted") {
    await recordEvent(tx, SYSTEM, { action: "vendor.restricted", vendorId, at, data: { from } });
    await emitStandingNotice(tx, vendorId, "restricted", at);
    return;
  }
  const [subscription] = await tx
    .select({ pastDueSince: vendorSubscriptions.pastDueSince })
    .from(vendorSubscriptions)
    .where(eq(vendorSubscriptions.vendorId, vendorId));
  await recordEvent(tx, SYSTEM, {
    action: "vendor.read_only",
    vendorId,
    at,
    data: { from, pastDueSince: (subscription?.pastDueSince ?? at).toISOString() },
  });
  await emitStandingNotice(tx, vendorId, "read_only", at);
}

export async function settleVendorStatus(tx: Tx, vendorId: string, at: Date): Promise<BillingStatus | null> {
  const [vendor] = await tx
    .select({ status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor || !BILLING_STATUSES.includes(vendor.status)) {
    return null;
  }
  const next = await billingStatusOf(tx, vendorId, at);
  if (next === vendor.status) {
    return null;
  }
  await writeStatus(tx, vendorId, vendor.status, next, at);
  return next;
}

export function vendorSuspended() {
  return new AppError("vendor_suspended", defineMessage("this vendor is suspended; contact the operator"));
}

function vendorReadOnly() {
  return new AppError(
    "vendor_read_only",
    defineMessage("this vendor has an unpaid invoice; its configuration is read-only until the payment is updated"),
  );
}

export interface StandingRequest {
  vendorId: string;
  method: string;
  isWrite: boolean;
  actsInLive: boolean;
  permission: string | undefined;
  isApiKey: boolean;
  isOwner: boolean;
}

function vendorMoving() {
  return new AppError("vendor_moving", defineMessage("this vendor is moving to self-hosted; its data is frozen"));
}

function isSuspendedOwnerAllowed(request: StandingRequest) {
  if (request.isApiKey || !request.isOwner) {
    return false;
  }
  return !request.isWrite || (request.permission !== undefined && SUSPENDED_OWNER_PERMISSIONS.has(request.permission));
}

export async function assertVendorStanding(db: Db | Tx, request: StandingRequest): Promise<void> {
  const [found] = await db
    .select({ status: vendors.status, movedAt: vendors.movedAt, suspendedAt: vendorSuspensions.at })
    .from(vendors)
    .leftJoin(vendorSuspensions, eq(vendorSuspensions.vendorId, vendors.id))
    .where(eq(vendors.id, request.vendorId));
  if (!found) {
    return;
  }
  if (found.suspendedAt !== null && (await isCloud(db))) {
    if (!isSuspendedOwnerAllowed(request)) {
      throw vendorSuspended();
    }
    return;
  }
  const isMoving = found.status === "moving" || found.movedAt !== null;
  if (isMoving && request.isWrite && request.permission !== undefined && FROZEN_WHILE_MOVING.has(request.permission)) {
    throw vendorMoving();
  }
  if (
    found.status === "read_only" &&
    request.isWrite &&
    request.actsInLive &&
    READ_ONLY_METHODS.has(request.method) &&
    request.permission !== undefined &&
    CONFIGURATION_PERMISSIONS.has(request.permission)
  ) {
    throw vendorReadOnly();
  }
}

export async function isSuspended(db: Db | Tx, vendorId: string): Promise<boolean> {
  return (await suspensionOf(db, vendorId)) !== null;
}

export async function assertNotSuspended(db: Db | Tx, vendorId: string): Promise<void> {
  if (await isSuspended(db, vendorId)) {
    throw vendorSuspended();
  }
}

export async function movedToOf(db: Db | Tx, vendorId: string): Promise<string | null> {
  const [found] = await db
    .select({ status: vendors.status, movedAt: vendors.movedAt, movedToUrl: vendors.movedToUrl })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  if (!found || (found.status !== "moving" && found.movedAt === null)) {
    return null;
  }
  return found.movedToUrl;
}

export async function isMoving(db: Db | Tx, vendorId: string): Promise<boolean> {
  return (await movedToOf(db, vendorId)) !== null;
}

export async function enterMoving(tx: Tx, vendorId: string, url: string): Promise<VendorStatus> {
  const [vendor] = await tx
    .select({ status: vendors.status, movedAt: vendors.movedAt })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor || vendor.movedAt !== null) {
    throw new AppError("vendor_moved", defineMessage("this vendor already moved to {url}"), { url });
  }
  if (vendor.status === "moving") {
    throw vendorMoving();
  }
  if (!BILLING_STATUSES.includes(vendor.status)) {
    throw new AppError("invalid_transition", defineMessage("this vendor cannot move while it is {status}"), {
      status: vendor.status,
    });
  }
  await tx.update(vendors).set({ status: "moving", movedToUrl: url }).where(eq(vendors.id, vendorId));
  return vendor.status;
}

async function statusAfterHold(tx: Tx, vendorId: string, at: Date): Promise<VendorStatus> {
  return (await suspensionOf(tx, vendorId)) ? "suspended" : billingStatusOf(tx, vendorId, at);
}

export async function leaveMoving(
  tx: Tx,
  vendorId: string,
  at: Date,
  outcome: "canceled" | "moved",
): Promise<VendorStatus> {
  const status = await statusAfterHold(tx, vendorId, at);
  await tx
    .update(vendors)
    .set(outcome === "moved" ? { status, movedAt: at } : { status, movedToUrl: null })
    .where(eq(vendors.id, vendorId));
  return status;
}

export async function areInstancesBlocked(db: Db | Tx, vendorId: string): Promise<boolean> {
  return (await suspensionOf(db, vendorId))?.blockInstances === true;
}

export async function purgeAtOf(db: Db | Tx, requestedAt: Date): Promise<Date> {
  return addDays(requestedAt, await instanceSetting(db, "cloud.deletion.graceDays"));
}

export async function areInstancesClosed(db: Db | Tx, vendorId: string, now: Date): Promise<boolean> {
  const [found] = await db
    .select({
      status: vendors.status,
      deletionRequestedAt: vendors.deletionRequestedAt,
      reservedUntil: vendors.reservedUntil,
    })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  if (found?.status === "deleting" && found.deletionRequestedAt !== null) {
    if (found.reservedUntil !== null || now >= (await purgeAtOf(db, found.deletionRequestedAt))) {
      return true;
    }
  }
  return areInstancesBlocked(db, vendorId);
}

export async function closedVendorOfHost(db: Db | Tx, hostname: string, now: Date): Promise<string | null> {
  const domain = await vendorHostDomain(db);
  const slug = domain !== null && hostname.endsWith(`.${domain}`) ? hostname.slice(0, -domain.length - 1) : null;
  const [found] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(
      and(
        inArray(vendors.status, ["deleting", "deleted"]),
        gt(vendors.reservedUntil, now),
        or(
          sql`${hostname} = any(${vendors.reservedHosts})`,
          slug === null ? undefined : eq(vendors.slug, slug),
          slug === null ? undefined : and(eq(vendors.previousSlug, slug), gt(vendors.slugAliasUntil, now)),
        ),
      ),
    )
    .limit(1);
  return found?.id ?? null;
}

function vendorDeleting() {
  return new AppError("invalid_transition", defineMessage("this vendor is already being deleted"));
}

export async function enterDeleting(tx: Tx, vendorId: string, at: Date): Promise<void> {
  const [vendor] = await tx
    .select({ status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor || vendor.status === "deleted") {
    throw new AppError("not_found", defineMessage("this vendor does not exist"));
  }
  if (vendor.status === "deleting") {
    throw vendorDeleting();
  }
  if (vendor.status === "moving") {
    throw vendorMoving();
  }
  await tx.update(vendors).set({ status: "deleting", deletionRequestedAt: at }).where(eq(vendors.id, vendorId));
}

export async function leaveDeleting(tx: Tx, vendorId: string, at: Date): Promise<VendorStatus> {
  const [vendor] = await tx
    .select({
      status: vendors.status,
      deletionRequestedAt: vendors.deletionRequestedAt,
      reservedUntil: vendors.reservedUntil,
    })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (vendor?.status !== "deleting" || vendor.deletionRequestedAt === null) {
    throw new AppError("invalid_transition", defineMessage("this vendor is not being deleted"));
  }
  if (vendor.reservedUntil !== null || at >= (await purgeAtOf(tx, vendor.deletionRequestedAt))) {
    throw new AppError("invalid_transition", defineMessage("the deletion of this vendor already started"));
  }
  const status = await statusAfterHold(tx, vendorId, at);
  await tx.update(vendors).set({ status, deletionRequestedAt: null }).where(eq(vendors.id, vendorId));
  return status;
}

export async function startVendorPurge(
  tx: Tx,
  vendorId: string,
  at: Date,
  hostsOf: () => Promise<string[]>,
): Promise<boolean> {
  const [vendor] = await tx
    .select({ status: vendors.status, reservedUntil: vendors.reservedUntil })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (vendor?.status !== "deleting") {
    return false;
  }
  if (vendor.reservedUntil !== null) {
    return true;
  }
  const refreshDays = await instanceSetting(tx, "cloud.deletion.instanceRefreshDays");
  await tx
    .update(vendors)
    .set({ reservedHosts: await hostsOf(), reservedUntil: addDays(at, refreshDays) })
    .where(eq(vendors.id, vendorId));
  return true;
}

export async function markVendorDeleted(tx: Tx, vendorId: string): Promise<void> {
  await tx
    .update(vendors)
    .set({ status: "deleted" })
    .where(and(eq(vendors.id, vendorId), eq(vendors.status, "deleting")));
}

export async function releaseExpiredHostReservations(db: Db | Tx, now: Date): Promise<void> {
  await db
    .update(vendors)
    .set({ reservedHosts: [] })
    .where(
      and(
        eq(vendors.status, "deleted"),
        lte(vendors.reservedUntil, now),
        sql`cardinality(${vendors.reservedHosts}) > 0`,
      ),
    );
}

async function assertCloudProfile(db: Db | Tx) {
  if (!(await isCloud(db))) {
    throw notFound("route");
  }
}

async function lockVendor(tx: Tx, vendorId: string) {
  const [vendor] = await tx
    .select({ status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor || vendor.status === "deleted") {
    throw new AppError("not_found", defineMessage("this vendor does not exist"));
  }
  return vendor;
}

function suspensionView(row: typeof vendorSuspensions.$inferSelect, status: VendorStatus) {
  return {
    vendorId: row.vendorId,
    status,
    reason: row.reason,
    note: row.note,
    blockInstances: row.blockInstances,
    suspendedBy: row.suspendedBy,
    at: row.at.toISOString(),
  };
}

export async function suspendVendor(
  deps: BaseDeps,
  session: Session,
  vendorId: string,
  input: { reason: SuspensionReason; note: string | null; blockInstances: boolean },
) {
  await assertCloudProfile(deps.db);
  await assertOperatorReauthenticated(deps, session);
  if (input.blockInstances && (input.reason !== "legal" || !input.note)) {
    throw new AppError(
      "invalid_request",
      defineMessage("blockInstances: only a legal suspension with a note can stop the instances"),
      {},
      { setting: "blockInstances" },
    );
  }
  const scoped = await withVendor(deps, vendorId);
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  return scoped.db.transaction(async (tx) => {
    const vendor = await lockVendor(tx, vendorId);
    const [previous] = await tx.select().from(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId));
    const values = {
      reason: input.reason,
      note: input.note,
      blockInstances: input.blockInstances,
      suspendedBy: session.userId,
    };
    const [row] = await tx
      .insert(vendorSuspensions)
      .values({ vendorId, ...values, at })
      .onConflictDoUpdate({ target: vendorSuspensions.vendorId, set: values })
      .returning();
    if (!row) {
      throw new Error("the suspension was not stored");
    }
    let status = vendor.status;
    if (BILLING_STATUSES.includes(vendor.status)) {
      status = "suspended";
      await tx.update(vendors).set({ status }).where(eq(vendors.id, vendorId));
    }
    const data = { reason: input.reason, blockInstances: input.blockInstances };
    await recordEvent(tx, actor, {
      action: "vendor.suspended",
      vendorId,
      at,
      data: { ...data, isUpdate: previous !== undefined },
    });
    await recordEvent(tx, actor, {
      action: "operator.action",
      vendorId,
      at,
      data: { action: "vendor.suspend", vendorId, ...data },
    });
    await recordInstanceEvent(tx, actor, "operator.action", at, { action: "vendor.suspend", vendorId, ...data });
    if (!previous) {
      await emitStandingNotice(tx, vendorId, "suspended", at);
    }
    return suspensionView(row, status);
  });
}

export async function unsuspendVendor(deps: BaseDeps, session: Session, vendorId: string) {
  await assertCloudProfile(deps.db);
  await assertOperatorReauthenticated(deps, session);
  const scoped = await withVendor(deps, vendorId);
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  return scoped.db.transaction(async (tx) => {
    const vendor = await lockVendor(tx, vendorId);
    const [removed] = await tx.delete(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId)).returning();
    if (!removed) {
      throw new AppError("not_found", defineMessage("this vendor is not suspended"));
    }
    let status = vendor.status;
    if (vendor.status === "suspended") {
      status = await billingStatusOf(tx, vendorId, at);
      await tx.update(vendors).set({ status }).where(eq(vendors.id, vendorId));
    }
    const data = { reason: removed.reason, blockInstances: removed.blockInstances };
    await recordEvent(tx, actor, {
      action: "vendor.unsuspended",
      vendorId,
      at,
      data: { reason: removed.reason, status },
    });
    await recordEvent(tx, actor, {
      action: "operator.action",
      vendorId,
      at,
      data: { action: "vendor.unsuspend", vendorId, ...data },
    });
    await recordInstanceEvent(tx, actor, "operator.action", at, { action: "vendor.unsuspend", vendorId, ...data });
    if (status === "read_only" || status === "restricted") {
      await emitStandingNotice(tx, vendorId, status, at);
    }
    return { vendorId, status };
  });
}
