import { notificationEvents } from "@marquekey/db/notifications";
import { type SalesContactStatus, salesContacts } from "@marquekey/db/sales-contacts";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";

const ORDER: Keyset = { sort: salesContacts.createdAt, id: salesContacts.id, direction: "desc" };

type Row = typeof salesContacts.$inferSelect;

function notFound() {
  return new AppError("not_found", defineMessage("sales contact not found"));
}

function visible(principal: Principal): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(salesContacts.vendorId, principal.vendorId),
    eq(salesContacts.mode, principal.mode),
    ids ? inArray(salesContacts.productId, [...ids]) : undefined,
  );
}

function assertVendorTeam(principal: Principal) {
  if (principal.resellerId !== null) {
    throw notFound();
  }
}

export function salesContactView(row: Row) {
  return {
    id: row.id,
    productId: row.productId,
    name: row.name,
    email: row.email,
    company: row.company,
    message: row.message,
    planHint: row.planHint,
    instance: row.instanceJkt,
    status: row.status,
    anonymizedAt: row.anonymizedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listSalesContacts(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined; status?: SalesContactStatus | undefined },
) {
  assertVendorTeam(principal);
  const window = await pageWindow(deps.db, request, "slc_");
  const rows = await deps.db
    .select()
    .from(salesContacts)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(salesContacts.productId, request.productId),
        request.status === undefined ? undefined : eq(salesContacts.status, request.status),
        afterPosition(window, ORDER),
      ),
    )
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), salesContactView);
}

async function ownedContact(tx: Tx, principal: Principal, id: string): Promise<Row> {
  assertVendorTeam(principal);
  const [row] = await tx
    .select()
    .from(salesContacts)
    .where(and(visible(principal), eq(salesContacts.id, id)))
    .for("update");
  if (!row) {
    throw notFound();
  }
  return row;
}

export async function setSalesContactStatus(
  deps: BaseDeps,
  principal: Principal,
  id: string,
  status: SalesContactStatus,
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedContact(tx, principal, id);
    if (before.status === status) {
      return salesContactView(before);
    }
    const [row] = await tx.update(salesContacts).set({ status }).where(eq(salesContacts.id, id)).returning();
    if (!row) {
      throw notFound();
    }
    await recordEvent(tx, principalActor(principal), {
      action: "sales_contact.handled",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      at: now,
      data: { salesContactId: row.id, from: before.status, to: status },
    });
    return salesContactView(row);
  });
}

export async function anonymizeSalesContact(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const before = await ownedContact(tx, principal, id);
    if (before.anonymizedAt !== null) {
      return;
    }
    await tx
      .update(salesContacts)
      .set({
        email: "",
        name: "",
        company: null,
        message: null,
        planHint: null,
        instanceJkt: null,
        ipTruncated: null,
        anonymizedAt: now,
      })
      .where(eq(salesContacts.id, id));
    await tx
      .update(notificationEvents)
      .set({
        subjectName: "",
        data: sql`${notificationEvents.data} || '{"email":"","company":null,"planHint":null}'::jsonb`,
      })
      .where(
        and(
          eq(notificationEvents.vendorId, before.vendorId),
          eq(notificationEvents.type, "sales.contact_received"),
          eq(notificationEvents.subjectRef, before.id),
        ),
      );
    await recordEvent(tx, principalActor(principal), {
      action: "sales_contact.anonymized",
      vendorId: before.vendorId,
      productId: before.productId,
      mode: before.mode,
      at: now,
      data: { salesContactId: before.id },
    });
  });
  return { status: true as const };
}
