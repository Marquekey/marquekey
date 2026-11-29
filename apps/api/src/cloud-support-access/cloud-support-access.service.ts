import type { Db } from "@marquekey/db";
import { supportAccessGrants } from "@marquekey/db/cloud-vendors";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addHours } from "@marquekey/platform/time";
import { and, eq, gt, isNull } from "drizzle-orm";
import { hasEvent, principalActor, recordEvent, recordInstanceEvent } from "../audit/audit.service.ts";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import type { Actor, BaseDeps, Principal, Session, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { instanceSetting } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { readSupportResource, type SupportResource } from "./cloud-support-access.reads.ts";

export type GrantState = "pending" | "active" | "ended" | "revoked" | "rejected";

type Grant = typeof supportAccessGrants.$inferSelect;

const GRANTS_ORDER = {
  sort: supportAccessGrants.requestedAt,
  id: supportAccessGrants.id,
  direction: "desc",
} as const;

function grantNotFound() {
  return new AppError("not_found", defineMessage("this support access does not exist"));
}

function grantState(grant: Grant, now: Date): GrantState {
  if (grant.revokedAt !== null) {
    return grant.approvedAt === null ? "rejected" : "revoked";
  }
  if (grant.expiresAt <= now) {
    return "ended";
  }
  return grant.approvedAt === null ? "pending" : "active";
}

function grantView(grant: Grant, now: Date, extra: { vendorName?: string; operatorEmail?: string } = {}) {
  return {
    id: grant.id,
    vendorId: grant.vendorId,
    ...extra,
    reason: grant.reason,
    durationHours: grant.durationHours,
    state: grantState(grant, now),
    requestedAt: grant.requestedAt.toISOString(),
    approvedAt: grant.approvedAt?.toISOString() ?? null,
    expiresAt: grant.expiresAt.toISOString(),
    revokedAt: grant.revokedAt?.toISOString() ?? null,
  };
}

async function openGrantOf(tx: Tx | Db, vendorId: string, now: Date) {
  const [grant] = await tx
    .select()
    .from(supportAccessGrants)
    .where(
      and(
        eq(supportAccessGrants.vendorId, vendorId),
        isNull(supportAccessGrants.revokedAt),
        gt(supportAccessGrants.expiresAt, now),
      ),
    );
  return grant ?? null;
}

export function refuseSupportWrite(): never {
  throw new AppError("support_access_read_only", defineMessage("a support access only reads; nothing was changed"));
}

export async function requestSupportAccess(
  deps: BaseDeps,
  session: Session,
  vendorId: string,
  input: { reason: string; durationHours: number },
) {
  await assertCloud(deps);
  const maxHours = await instanceSetting(deps.db, "support.access.maxHours");
  if (input.durationHours > maxHours) {
    throw new AppError(
      "invalid_request",
      defineMessage("durationHours: a support access lasts at most {max} hours"),
      {
        max: maxHours,
      },
      { setting: "durationHours" },
    );
  }
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  return deps.db.transaction(async (tx) => {
    const [vendor] = await tx
      .select({ id: vendors.id, name: vendors.name, status: vendors.status })
      .from(vendors)
      .where(eq(vendors.id, vendorId))
      .for("update");
    if (!vendor || vendor.status === "deleted") {
      throw new AppError("not_found", defineMessage("this vendor does not exist"));
    }
    if (await openGrantOf(tx, vendorId, at)) {
      throw new AppError("support_access_pending", defineMessage("this vendor already has a support access open"));
    }
    const id = newId("sag_", at);
    const [grant] = await tx
      .insert(supportAccessGrants)
      .values({
        id,
        vendorId,
        operatorUserId: session.userId,
        reason: input.reason,
        durationHours: input.durationHours,
        requestedAt: at,
        expiresAt: addHours(at, input.durationHours),
      })
      .returning();
    if (!grant) {
      throw new Error("the support access was not stored");
    }
    const data = { grantId: id, reason: input.reason, durationHours: input.durationHours };
    await recordEvent(tx, actor, { action: "support_access.requested", vendorId, at, data });
    await recordInstanceEvent(tx, actor, "support_access.requested", at, data);
    await emitNotice(tx, {
      type: "support_access.requested",
      vendorId,
      resellerId: null,
      mode: null,
      severity: "warning",
      subject: { type: "vendor", ref: vendorId, name: vendor.name },
      dedupeKey: `support_access.requested:${id}`,
      data,
      at,
    });
    return grantView(grant, at, { vendorName: vendor.name });
  });
}

export async function listOperatorGrants(deps: BaseDeps, session: Session, request: PageRequest) {
  await assertCloud(deps);
  const window = await pageWindow(deps.db, request, "sag_");
  const now = deps.now();
  const rows = await deps.db
    .select({ grant: supportAccessGrants, vendorName: vendors.name })
    .from(supportAccessGrants)
    .innerJoin(vendors, eq(vendors.id, supportAccessGrants.vendorId))
    .where(and(eq(supportAccessGrants.operatorUserId, session.userId), afterPosition(window, GRANTS_ORDER)))
    .orderBy(...orderOf(GRANTS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    ({ grant }) => ({ key: grant.requestedAt, id: grant.id }),
    ({ grant, vendorName }) => grantView(grant, now, { vendorName }),
  );
}

async function ownGrant(tx: Tx, session: Session, grantId: string) {
  const [grant] = await tx
    .select()
    .from(supportAccessGrants)
    .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.operatorUserId, session.userId)))
    .for("update");
  if (!grant) {
    throw grantNotFound();
  }
  return grant;
}

export async function endOperatorGrant(deps: BaseDeps, session: Session, grantId: string) {
  await assertCloud(deps);
  const at = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  return deps.db.transaction(async (tx) => {
    const grant = await ownGrant(tx, session, grantId);
    return closeGrant(tx, actor, grant, "operator", at);
  });
}

async function closeGrant(tx: Tx, actor: Actor, grant: Grant, by: "owner" | "operator", at: Date) {
  if (grantState(grant, at) !== "pending" && grantState(grant, at) !== "active") {
    throw new AppError("support_access_inactive", defineMessage("this support access has already ended"));
  }
  const [updated] = await tx
    .update(supportAccessGrants)
    .set({ revokedAt: at })
    .where(eq(supportAccessGrants.id, grant.id))
    .returning();
  if (!updated) {
    throw new Error("the support access was not updated");
  }
  const data = { grantId: grant.id, by, wasApproved: grant.approvedAt !== null };
  await recordEvent(tx, actor, { action: "support_access.revoked", vendorId: grant.vendorId, at, data });
  await recordInstanceEvent(tx, actor, "support_access.revoked", at, data);
  return grantView(updated, at);
}

export async function listVendorGrants(deps: BaseDeps, vendorId: string, request: PageRequest) {
  await assertCloud(deps);
  const window = await pageWindow(deps.db, request, "sag_");
  const now = deps.now();
  const rows = await deps.db
    .select({ grant: supportAccessGrants, operatorEmail: users.email })
    .from(supportAccessGrants)
    .innerJoin(users, eq(users.id, supportAccessGrants.operatorUserId))
    .where(and(eq(supportAccessGrants.vendorId, vendorId), afterPosition(window, GRANTS_ORDER)))
    .orderBy(...orderOf(GRANTS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    ({ grant }) => ({ key: grant.requestedAt, id: grant.id }),
    ({ grant, operatorEmail }) => grantView(grant, now, { operatorEmail }),
  );
}

async function vendorGrant(tx: Tx, vendorId: string, grantId: string) {
  const [grant] = await tx
    .select()
    .from(supportAccessGrants)
    .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.vendorId, vendorId)))
    .for("update");
  if (!grant) {
    throw grantNotFound();
  }
  return grant;
}

export async function approveSupportAccess(deps: BaseDeps, principal: Principal, grantId: string) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const at = deps.now();
  return deps.db.transaction(async (tx) => {
    const grant = await vendorGrant(tx, principal.vendorId, grantId);
    if (grantState(grant, at) !== "pending") {
      throw new AppError("support_access_inactive", defineMessage("this support access request is not pending"));
    }
    const [updated] = await tx
      .update(supportAccessGrants)
      .set({ approvedBy: principal.userId, approvedAt: at, expiresAt: addHours(at, grant.durationHours) })
      .where(eq(supportAccessGrants.id, grantId))
      .returning();
    if (!updated) {
      throw new Error("the support access was not updated");
    }
    const actor = principalActor(principal);
    const data = { grantId, expiresAt: updated.expiresAt.toISOString() };
    await recordEvent(tx, actor, { action: "support_access.approved", vendorId: grant.vendorId, at, data });
    await recordInstanceEvent(tx, actor, "support_access.approved", at, data);
    return grantView(updated, at);
  });
}

export async function revokeSupportAccess(deps: BaseDeps, principal: Principal, grantId: string) {
  await assertCloud(deps);
  const at = deps.now();
  return deps.db.transaction(async (tx) => {
    const grant = await vendorGrant(tx, principal.vendorId, grantId);
    return closeGrant(tx, principalActor(principal), grant, "owner", at);
  });
}

async function recordView(tx: Tx, actor: Actor, grant: Grant, resource: SupportResource, at: Date) {
  const hour = at.toISOString().slice(0, 13);
  const seen = await hasEvent(tx, {
    vendorId: grant.vendorId,
    action: "support_access.viewed",
    data: { grantId: grant.id, resource, hour },
  });
  if (seen) {
    return;
  }
  const data = { grantId: grant.id, resource, hour };
  await recordEvent(tx, actor, { action: "support_access.viewed", vendorId: grant.vendorId, at, data });
  await recordInstanceEvent(tx, actor, "support_access.viewed", at, data);
}

export async function viewSupportAccess(
  deps: BaseDeps,
  session: Session,
  grantId: string,
  resource: SupportResource,
  request: PageRequest,
) {
  await assertCloud(deps);
  const at = deps.now();
  const [found] = await deps.db
    .select({ vendorId: supportAccessGrants.vendorId })
    .from(supportAccessGrants)
    .where(and(eq(supportAccessGrants.id, grantId), eq(supportAccessGrants.operatorUserId, session.userId)));
  if (!found) {
    throw grantNotFound();
  }
  const scoped = await withVendor(deps, found.vendorId);
  const actor: Actor = { type: "user", id: session.userId };
  return scoped.db.transaction(async (tx) => {
    const [grant] = await tx.select().from(supportAccessGrants).where(eq(supportAccessGrants.id, grantId)).for("share");
    if (!grant || grantState(grant, at) !== "active") {
      throw new AppError("support_access_inactive", defineMessage("this support access is not active"));
    }
    await recordView(tx, actor, grant, resource, at);
    return readSupportResource(tx, grant.vendorId, resource, request);
  });
}
