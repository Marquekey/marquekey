import { storeCustomers, storeMagicLinks, storeSessions } from "@marquekey/db/store-users";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";

const ORDER: Keyset = { sort: storeCustomers.createdAt, id: storeCustomers.id, direction: "desc" };

type Row = typeof storeCustomers.$inferSelect;

function notFound() {
  return new AppError("not_found", defineMessage("store customer not found"));
}

function visible(principal: Principal) {
  if (principal.resellerId !== null) {
    throw notFound();
  }
  return and(eq(storeCustomers.vendorId, principal.vendorId), eq(storeCustomers.mode, principal.mode));
}

function view(row: Row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

export async function listStoreCustomers(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { email?: string | undefined },
) {
  const scope = visible(principal);
  const window = await pageWindow(deps.db, request, "scu_");
  const wanted = request.email?.trim().toLowerCase();
  const rows = await deps.db
    .select()
    .from(storeCustomers)
    .where(
      and(
        scope,
        wanted === undefined || wanted === ""
          ? undefined
          : sql`lower(${storeCustomers.email}) like ${`%${wanted.replace(/[\\%_]/g, "\\$&")}%`}`,
        afterPosition(window, ORDER),
      ),
    )
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), view);
}

export async function anonymizeStoreCustomer(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  const scope = visible(principal);
  await deps.db.transaction(async (tx: Tx) => {
    const [before] = await tx
      .select()
      .from(storeCustomers)
      .where(and(scope, eq(storeCustomers.id, id)))
      .for("update");
    if (!before) {
      throw notFound();
    }
    if (before.deletedAt !== null) {
      return;
    }
    await tx
      .delete(storeSessions)
      .where(
        and(
          eq(storeSessions.vendorId, before.vendorId),
          eq(storeSessions.mode, before.mode),
          eq(storeSessions.storeCustomerId, before.id),
        ),
      );
    await tx
      .delete(storeMagicLinks)
      .where(
        and(
          eq(storeMagicLinks.vendorId, before.vendorId),
          eq(storeMagicLinks.mode, before.mode),
          sql`lower(${storeMagicLinks.email}) = ${before.email.toLowerCase()}`,
        ),
      );
    await tx
      .update(storeCustomers)
      .set({
        email: `deleted-${before.id}@deleted.invalid`,
        name: null,
        googleSub: null,
        githubId: null,
        emailVerifiedAt: null,
        deletedAt: now,
      })
      .where(and(eq(storeCustomers.id, before.id), isNull(storeCustomers.deletedAt)));
    await recordEvent(tx, principalActor(principal), {
      action: "store_customer.anonymized",
      vendorId: before.vendorId,
      mode: before.mode,
      at: now,
      data: { storeCustomerId: before.id },
    });
  });
  return { status: true as const };
}
