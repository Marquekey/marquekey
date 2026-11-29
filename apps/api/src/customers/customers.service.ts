import type { Db, Tx } from "@marquekey/db";
import { contacts, customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { paymentLinks } from "@marquekey/db/payment-links";
import { stripeCustomers } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, exists, ilike, inArray, or, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { archivedFilter, type Reach, resellerReach } from "../infra/scope.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { resellerProductOf } from "../resellers/resellers.service.ts";

export type CustomerRow = typeof customers.$inferSelect;
export type ContactRow = typeof contacts.$inferSelect;

export interface ContactInput {
  email: string;
  name?: string | undefined;
  locale?: string | undefined;
}

export interface CustomerInput {
  name: string;
  externalRef?: string | null | undefined;
  notes?: string | null | undefined;
}

const CUSTOMERS_ORDER: Keyset = { sort: customers.name, id: customers.id, direction: "asc" };

const CUSTOMER_NOT_FOUND = defineMessage("customer not found");
const CONTACT_NOT_FOUND = defineMessage("contact not found");
const CONTACT_IN_USE = defineMessage("a payment link is addressed to this contact");

export async function customerName(tx: Tx, ref: { vendorId: string; mode: string; customerId: string }) {
  const [row] = await tx
    .select({ name: customers.name })
    .from(customers)
    .where(and(eq(customers.vendorId, ref.vendorId), eq(customers.mode, ref.mode), eq(customers.id, ref.customerId)));
  return row?.name ?? null;
}

export function customerView(row: CustomerRow) {
  return {
    id: row.id,
    name: row.name,
    resellerId: row.resellerId,
    externalRef: row.externalRef,
    notes: row.notes,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function contactView(row: ContactRow) {
  return {
    id: row.id,
    customerId: row.customerId,
    email: row.email,
    name: row.name,
    locale: row.locale,
    portalRole: row.portalRole,
    createdAt: row.createdAt.toISOString(),
  };
}

function licenseOf() {
  return and(
    eq(licenses.vendorId, customers.vendorId),
    eq(licenses.mode, customers.mode),
    eq(licenses.customerId, customers.id),
  );
}

function visibleCustomers(db: Db | Tx, principal: Principal, reach: Reach = "write"): SQL | undefined {
  const ids = principal.resellerId === null ? principal.productIds : undefined;
  return and(
    eq(customers.vendorId, principal.vendorId),
    eq(customers.mode, principal.mode),
    resellerReach(customers.resellerId, principal, reach),
    ids
      ? or(
          eq(customers.creatorApiKeyId, principal.apiKey?.id ?? ""),
          exists(
            db
              .select({ one: sql`1` })
              .from(licenses)
              .where(and(licenseOf(), inArray(licenses.productId, [...ids]))),
          ),
        )
      : undefined,
  );
}

export async function ownedCustomer(
  db: Db | Tx,
  principal: Principal,
  id: string,
  lock?: "update",
  reach: Reach = "write",
) {
  const query = db
    .select()
    .from(customers)
    .where(and(visibleCustomers(db, principal, reach), eq(customers.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", CUSTOMER_NOT_FOUND);
  }
  return row;
}

export async function customerForLicense(db: Db | Tx, principal: Principal, id: string): Promise<CustomerRow> {
  const [row] = await db
    .select()
    .from(customers)
    .where(and(visibleCustomers(db, principal), eq(customers.id, id)));
  if (!row) {
    throw new AppError("unknown_customer", defineMessage("the customer does not exist"));
  }
  if (row.archivedAt !== null) {
    throw new AppError("customer_archived", defineMessage("the customer is archived"));
  }
  return row;
}

function escapeLike(text: string): string {
  return `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

export async function listCustomers(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { q?: string | undefined; archived?: "include" | "only" | undefined },
) {
  const window = await pageWindow(deps.db, request, "cus_");
  const archived = archivedFilter(customers.archivedAt, request.archived);
  const like = request.q ? escapeLike(request.q) : undefined;
  const rows = await deps.db
    .select()
    .from(customers)
    .where(
      and(
        visibleCustomers(deps.db, principal, "read"),
        archived,
        like
          ? or(
              ilike(customers.name, like),
              ilike(customers.externalRef, like),
              exists(
                deps.db
                  .select({ one: sql`1` })
                  .from(contacts)
                  .where(
                    and(
                      eq(contacts.vendorId, customers.vendorId),
                      eq(contacts.mode, customers.mode),
                      eq(contacts.customerId, customers.id),
                      ilike(contacts.email, like),
                    ),
                  ),
              ),
            )
          : undefined,
        afterPosition(window, CUSTOMERS_ORDER),
      ),
    )
    .orderBy(...orderOf(CUSTOMERS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.name, id: row.id }), customerView);
}

export async function contactsOf(
  db: Db | Tx,
  scope: { vendorId: string; mode: string },
  customerId: string,
  ids?: readonly string[],
) {
  return db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.vendorId, scope.vendorId),
        eq(contacts.mode, scope.mode),
        eq(contacts.customerId, customerId),
        ids ? inArray(contacts.id, [...ids]) : undefined,
      ),
    )
    .orderBy(contacts.createdAt, contacts.id);
}

export async function getCustomer(deps: BaseDeps, principal: Principal, id: string) {
  const row = await ownedCustomer(deps.db, principal, id, undefined, "read");
  const list = await contactsOf(deps.db, principal, id);
  return { ...customerView(row), contacts: list.map(contactView) };
}

function contactExists(setting: string) {
  return new AppError(
    "contact_exists",
    defineMessage("this customer already has a contact with this email"),
    {},
    { setting },
  );
}

async function insertContacts(
  tx: Tx,
  principal: Principal,
  customerId: string,
  inputs: readonly ContactInput[],
  now: Date,
  firstIsManager: boolean,
) {
  if (inputs.length === 0) {
    return [];
  }
  const locale = (await readVendorSettings(tx, principal.vendorId, ["locales.default"]))["locales.default"];
  const rows = inputs.map((input, index) => ({
    id: newId("con_", now),
    vendorId: principal.vendorId,
    mode: principal.mode,
    customerId,
    email: input.email.trim(),
    name: input.name ?? null,
    locale: input.locale ?? locale,
    portalRole: firstIsManager && index === 0 ? ("manager" as const) : ("viewer" as const),
    createdAt: now,
  }));
  return tx.insert(contacts).values(rows).returning();
}

async function assertRoomForContacts(tx: Tx, principal: Principal, customerId: string | null, adding: number) {
  const max = (await readSettings(tx, ["customers.maxContacts"]))["customers.maxContacts"];
  const [counted] =
    customerId === null
      ? [{ total: 0 }]
      : await tx
          .select({ total: count() })
          .from(contacts)
          .where(
            and(
              eq(contacts.vendorId, principal.vendorId),
              eq(contacts.mode, principal.mode),
              eq(contacts.customerId, customerId),
            ),
          );
  if ((counted?.total ?? 0) + adding > max) {
    throw new AppError("invalid_request", defineMessage("a customer has at most {max} contacts"), { max }, { max });
  }
}

const IMPORT_BATCH = 500;

export async function insertImportedCustomers(
  tx: Tx,
  rows: { customers: (typeof customers.$inferInsert)[]; contacts: (typeof contacts.$inferInsert)[] },
) {
  for (let start = 0; start < rows.customers.length; start += IMPORT_BATCH) {
    await tx.insert(customers).values(rows.customers.slice(start, start + IMPORT_BATCH));
  }
  for (let start = 0; start < rows.contacts.length; start += IMPORT_BATCH) {
    await tx.insert(contacts).values(rows.contacts.slice(start, start + IMPORT_BATCH));
  }
}

export async function createCustomer(
  deps: BaseDeps,
  principal: Principal,
  input: CustomerInput & { contacts: ContactInput[] },
) {
  const emails = input.contacts.map((contact) => contact.email.trim().toLowerCase());
  if (new Set(emails).size !== emails.length) {
    throw contactExists("contacts");
  }
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await assertRoomForContacts(tx, principal, null, input.contacts.length);
      const resellerProductId = await resellerProductOf(tx, principal);
      const [row] = await tx
        .insert(customers)
        .values({
          id: newId("cus_", now),
          vendorId: principal.vendorId,
          mode: principal.mode,
          resellerId: principal.resellerId,
          resellerProductId,
          name: input.name,
          externalRef: input.externalRef ?? null,
          notes: input.notes ?? null,
          creatorApiKeyId: principal.apiKey?.id ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const customer = row as CustomerRow;
      const created = await insertContacts(tx, principal, customer.id, input.contacts, now, true);
      await recordForPrincipal(tx, principal, {
        action: "customer.created",
        vendorId: principal.vendorId,
        mode: principal.mode,
        at: now,
        customerId: customer.id,
        data: { customerId: customer.id, contacts: created.length },
      });
      for (const contact of created) {
        await recordForPrincipal(tx, principal, {
          action: "contact.created",
          vendorId: principal.vendorId,
          mode: principal.mode,
          at: now,
          customerId: customer.id,
          data: { customerId: customer.id, contactId: contact.id },
        });
      }
      return { ...customerView(customer), contacts: created.map(contactView) };
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? duplicate(error) : error;
    });
}

function duplicate(error: unknown): AppError {
  const constraint = String((error as { cause?: { constraint_name?: string } }).cause?.constraint_name ?? "");
  return constraint.includes("contacts")
    ? contactExists("contacts")
    : new AppError(
        "customer_exists",
        defineMessage("a customer with this external reference already exists"),
        {},
        { setting: "externalRef" },
      );
}

export async function updateCustomer(deps: BaseDeps, principal: Principal, id: string, patch: Partial<CustomerInput>) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const before = await ownedCustomer(tx, principal, id, "update");
      const values = {
        name: patch.name ?? before.name,
        externalRef: patch.externalRef === undefined ? before.externalRef : patch.externalRef,
        notes: patch.notes === undefined ? before.notes : patch.notes,
      };
      const changed = (Object.keys(values) as (keyof typeof values)[]).filter((key) => values[key] !== before[key]);
      if (changed.length === 0) {
        return customerView(before);
      }
      const [row] = await tx
        .update(customers)
        .set({ ...values, updatedAt: now })
        .where(eq(customers.id, id))
        .returning();
      await recordForPrincipal(tx, principal, {
        action: "customer.updated",
        vendorId: principal.vendorId,
        mode: principal.mode,
        at: now,
        customerId: id,
        data: { customerId: id, changed },
      });
      return customerView(row as CustomerRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? duplicate(error) : error;
    });
}

export async function setCustomerArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedCustomer(tx, principal, id, "update");
    if ((before.archivedAt !== null) === archived) {
      return customerView(before);
    }
    const [row] = await tx
      .update(customers)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(customers.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: archived ? "customer.archived" : "customer.unarchived",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      customerId: id,
      data: { customerId: id },
    });
    return customerView(row as CustomerRow);
  });
}

export async function deleteCustomer(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const before = await ownedCustomer(tx, principal, id, "update");
    const [used] = await tx
      .select({ total: count() })
      .from(licenses)
      .where(
        and(eq(licenses.vendorId, before.vendorId), eq(licenses.mode, before.mode), eq(licenses.customerId, before.id)),
      );
    const [ordered] = await tx
      .select({ total: count() })
      .from(orders)
      .where(and(eq(orders.vendorId, before.vendorId), eq(orders.mode, before.mode), eq(orders.customerId, before.id)));
    if ((used?.total ?? 0) > 0 || (ordered?.total ?? 0) > 0) {
      throw new AppError(
        "customer_has_licenses",
        defineMessage("the customer has licenses or orders and cannot be deleted"),
      );
    }
    await tx
      .delete(stripeCustomers)
      .where(
        and(
          eq(stripeCustomers.vendorId, before.vendorId),
          eq(stripeCustomers.mode, before.mode),
          eq(stripeCustomers.customerId, before.id),
        ),
      );
    await tx
      .delete(contacts)
      .where(
        and(eq(contacts.vendorId, before.vendorId), eq(contacts.mode, before.mode), eq(contacts.customerId, before.id)),
      );
    await tx.delete(customers).where(eq(customers.id, id));
    await recordForPrincipal(tx, principal, {
      action: "customer.deleted",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      customerId: id,
      data: { customerId: id },
    });
  });
}

export async function listContacts(deps: BaseDeps, principal: Principal, customerId: string) {
  await ownedCustomer(deps.db, principal, customerId, undefined, "read");
  return { data: (await contactsOf(deps.db, principal, customerId)).map(contactView), nextCursor: null };
}

export async function addContact(deps: BaseDeps, principal: Principal, customerId: string, input: ContactInput) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await ownedCustomer(tx, principal, customerId, "update");
      await assertRoomForContacts(tx, principal, customerId, 1);
      const existing = await contactsOf(tx, principal, customerId);
      const [row] = await insertContacts(tx, principal, customerId, [input], now, existing.length === 0);
      await recordForPrincipal(tx, principal, {
        action: "contact.created",
        vendorId: principal.vendorId,
        mode: principal.mode,
        at: now,
        customerId,
        data: { customerId, contactId: (row as ContactRow).id },
      });
      return contactView(row as ContactRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? contactExists("email") : error;
    });
}

export async function deleteContact(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select({ contact: contacts })
      .from(contacts)
      .innerJoin(
        customers,
        and(
          eq(customers.vendorId, contacts.vendorId),
          eq(customers.mode, contacts.mode),
          eq(customers.id, contacts.customerId),
        ),
      )
      .where(and(visibleCustomers(tx, principal), eq(contacts.id, id)));
    if (!found) {
      throw new AppError("not_found", CONTACT_NOT_FOUND);
    }
    const [linked] = await tx
      .select({ id: paymentLinks.id })
      .from(paymentLinks)
      .where(
        and(
          eq(paymentLinks.vendorId, found.contact.vendorId),
          eq(paymentLinks.mode, found.contact.mode),
          eq(paymentLinks.contactId, id),
        ),
      )
      .limit(1);
    if (linked) {
      throw new AppError("contact_in_use", CONTACT_IN_USE);
    }
    await tx.delete(contacts).where(eq(contacts.id, id));
    await recordForPrincipal(tx, principal, {
      action: "contact.deleted",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      customerId: found.contact.customerId,
      data: { customerId: found.contact.customerId, contactId: id },
    });
  });
}
