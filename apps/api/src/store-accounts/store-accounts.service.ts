import { contacts, customers } from "@marquekey/db/customers";
import { storeCustomers, storeMagicLinks, storeSessions } from "@marquekey/db/store-users";
import { defineMessage, type Locale } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addMinutes } from "@marquekey/platform/time";
import { and, asc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueTemplatedEmail } from "../infra/mailer.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import {
  createStoreSession,
  customerActor,
  invalidToken,
  limitSignIn,
  type RequestMeta,
  type StoreCustomerRow,
  type StoreHost,
} from "./store-accounts.session.ts";

export type SocialIdentity = { provider: "google"; sub: string } | { provider: "github"; id: string };

export interface VerifiedIdentity {
  email: string;
  name: string | null;
  locale: Locale;
  social: SocialIdentity | null;
}

const normalized = (email: string) => email.trim().toLowerCase();

export async function requestMagicLink(
  deps: Deps,
  host: StoreHost,
  input: { email: string; locale: Locale },
  meta: RequestMeta,
) {
  await limitSignIn(deps, meta.ip);
  const email = normalized(input.email);
  const perEmail = await instanceSetting(deps.db, "store.magicLinkPerEmailPerHour");
  const isLimited = await enforceRateLimit(
    deps.db,
    `store:magic-link:${host.vendorId}:${host.mode}:${hashSecret(email)}`,
    { max: perEmail, seconds: 3600 },
    deps.now(),
  ).then(
    () => false,
    (error: unknown) => {
      if (error instanceof AppError && error.code === "rate_limited") {
        return true;
      }
      throw error;
    },
  );
  if (isLimited) {
    return { status: true as const };
  }
  const now = deps.now();
  const minutes = await vendorSetting(deps.db, host.vendorId, "store.magicLinkTtlMinutes");
  const token = generateSecret("mk_ml_");
  const [known] = await deps.db
    .select({ locale: storeCustomers.locale })
    .from(storeCustomers)
    .where(byEmail(host, email));
  await deps.db.transaction(async (tx) => {
    await tx.insert(storeMagicLinks).values({
      tokenHash: hashSecret(token),
      vendorId: host.vendorId,
      mode: host.mode,
      email,
      expiresAt: addMinutes(now, minutes),
      createdAt: now,
    });
    await enqueueTemplatedEmail(tx, deps, {
      key: "magic_link",
      to: email,
      locale: known?.locale ?? input.locale,
      vendor: { id: host.vendorId, mode: host.mode },
      resellerId: host.resellerId,
      origin: `${host.origin}${host.prefix}`,
      values: { "link.url": `${host.origin}${host.landing}/sign-in#token=${token}`, "link.minutes": String(minutes) },
    });
  });
  return { status: true as const };
}

export async function redeemMagicLink(deps: Deps, host: StoreHost, token: string, meta: RequestMeta, locale: Locale) {
  await limitSignIn(deps, meta.ip);
  return deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [link] = await tx
      .update(storeMagicLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(storeMagicLinks.tokenHash, hashSecret(token)),
          eq(storeMagicLinks.vendorId, host.vendorId),
          eq(storeMagicLinks.mode, host.mode),
          isNull(storeMagicLinks.usedAt),
          gt(storeMagicLinks.expiresAt, now),
        ),
      )
      .returning({ email: storeMagicLinks.email });
    if (!link) {
      throw invalidToken();
    }
    const customer = await signInCustomer(deps, tx, host, { email: link.email, name: null, locale, social: null });
    const session = await createStoreSession(deps, tx, host, customer.id, meta);
    return { session, account: await accountView(tx, host, customer) };
  });
}

function byEmail(host: Pick<StoreHost, "vendorId" | "mode">, email: string) {
  return and(
    eq(storeCustomers.vendorId, host.vendorId),
    eq(storeCustomers.mode, host.mode),
    sql`lower(${storeCustomers.email}) = ${email}`,
  );
}

function bySocial(host: Pick<StoreHost, "vendorId" | "mode">, social: SocialIdentity) {
  return and(
    eq(storeCustomers.vendorId, host.vendorId),
    eq(storeCustomers.mode, host.mode),
    social.provider === "google" ? eq(storeCustomers.googleSub, social.sub) : eq(storeCustomers.githubId, social.id),
  );
}

function socialColumns(social: SocialIdentity | null) {
  if (social === null) {
    return {};
  }
  return social.provider === "google" ? { googleSub: social.sub } : { githubId: social.id };
}

function holdsOtherIdentity(row: StoreCustomerRow, social: SocialIdentity | null): boolean {
  if (social === null) {
    return false;
  }
  return social.provider === "google"
    ? row.googleSub !== null && row.googleSub !== social.sub
    : row.githubId !== null && row.githubId !== social.id;
}

export async function signInCustomer(
  deps: Pick<Deps, "now">,
  tx: Tx,
  host: StoreHost,
  identity: VerifiedIdentity,
): Promise<StoreCustomerRow> {
  const now = deps.now();
  const email = normalized(identity.email);
  const [linked] = identity.social
    ? await tx.select().from(storeCustomers).where(bySocial(host, identity.social)).for("update")
    : [];
  if (linked) {
    return usable(linked);
  }
  const [created] = await tx
    .insert(storeCustomers)
    .values({
      id: newId("scu_", now),
      vendorId: host.vendorId,
      mode: host.mode,
      email,
      emailVerifiedAt: now,
      name: identity.name,
      locale: identity.locale,
      ...socialColumns(identity.social),
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (created) {
    await recordEvent(tx, customerActor(created), {
      action: "store_customer.created",
      vendorId: host.vendorId,
      mode: host.mode,
      at: now,
      data: { storeCustomerId: created.id, via: identity.social?.provider ?? "email" },
    });
    return created;
  }
  const [existing] = await tx.select().from(storeCustomers).where(byEmail(host, email)).for("update");
  if (!existing || holdsOtherIdentity(existing, identity.social)) {
    throw invalidToken();
  }
  const [updated] = await tx
    .update(storeCustomers)
    .set({ emailVerifiedAt: existing.emailVerifiedAt ?? now, ...socialColumns(identity.social) })
    .where(eq(storeCustomers.id, existing.id))
    .returning();
  return usable(updated ?? existing);
}

function usable(row: StoreCustomerRow): StoreCustomerRow {
  if (row.deletedAt !== null) {
    throw invalidToken();
  }
  return row;
}

export async function linkedContacts(db: Deps["db"] | Tx, host: StoreHost, email: string) {
  return db
    .select({
      contactId: contacts.id,
      customerId: customers.id,
      customerName: customers.name,
      portalRole: contacts.portalRole,
    })
    .from(contacts)
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, contacts.vendorId),
        eq(customers.mode, contacts.mode),
        eq(customers.id, contacts.customerId),
      ),
    )
    .where(
      and(
        eq(contacts.vendorId, host.vendorId),
        eq(contacts.mode, host.mode),
        sql`lower(${contacts.email}) = ${normalized(email)}`,
        isNull(customers.archivedAt),
        resellerMatches(customers.resellerId, host),
      ),
    )
    .orderBy(asc(customers.name), asc(customers.id));
}

export async function accountView(db: Deps["db"] | Tx, host: StoreHost, customer: StoreCustomerRow) {
  const linked = await linkedContacts(db, host, customer.email);
  return {
    id: customer.id,
    email: customer.email,
    name: customer.name,
    locale: customer.locale,
    contacts: linked,
    needsProfile: linked.length === 0,
  };
}

export async function completeAccount(
  deps: Deps,
  host: StoreHost,
  customer: StoreCustomerRow,
  input: { name: string; companyName?: string | undefined },
) {
  return deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .update(storeCustomers)
      .set({ name: input.name })
      .where(eq(storeCustomers.id, customer.id))
      .returning();
    const current = locked ?? customer;
    if ((await linkedContacts(tx, host, current.email)).length > 0) {
      return accountView(tx, host, current);
    }
    if (input.companyName === undefined) {
      throw new AppError(
        "invalid_request",
        defineMessage("companyName: enter the name of your company"),
        {},
        { setting: "companyName" },
      );
    }
    await insertCompany(tx, deps, host, current, { contactName: input.name, companyName: input.companyName });
    return accountView(tx, host, current);
  });
}

async function insertCompany(
  tx: Tx,
  deps: Pick<Deps, "now">,
  host: StoreHost,
  customer: StoreCustomerRow,
  input: { contactName: string | null; companyName: string },
): Promise<string> {
  const now = deps.now();
  const actor = customerActor(customer);
  const customerId = newId("cus_", now);
  await tx.insert(customers).values({
    id: customerId,
    vendorId: host.vendorId,
    mode: host.mode,
    resellerId: host.resellerId,
    resellerProductId: host.resellerId === null ? null : host.productId,
    name: input.companyName,
    createdAt: now,
    updatedAt: now,
  });
  const contactId = newId("con_", now);
  await tx.insert(contacts).values({
    id: contactId,
    vendorId: host.vendorId,
    mode: host.mode,
    customerId,
    email: customer.email,
    name: input.contactName,
    locale: customer.locale,
    portalRole: "manager",
    createdAt: now,
  });
  const event = { vendorId: host.vendorId, mode: host.mode, at: now, customerId, resellerId: host.resellerId };
  await recordEvent(tx, actor, { ...event, action: "customer.created", data: { customerId, contacts: 1 } });
  await recordEvent(tx, actor, { ...event, action: "contact.created", data: { customerId, contactId } });
  await recordEvent(tx, actor, {
    ...event,
    action: "store_customer.linked",
    data: { storeCustomerId: customer.id, customerId, contactId },
  });
  return customerId;
}

export async function companyOfBuyer(
  tx: Tx,
  deps: Pick<Deps, "now">,
  host: StoreHost,
  buyer: StoreCustomerRow,
  input: { customerId?: string | undefined; companyName?: string | undefined },
): Promise<string> {
  if (input.customerId !== undefined && input.companyName !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("customerId: send a company or a new company name, not both"),
      {},
      { setting: "customerId" },
    );
  }
  if (input.companyName !== undefined) {
    return insertCompany(tx, deps, host, buyer, { contactName: buyer.name, companyName: input.companyName });
  }
  const linked = await linkedContacts(tx, host, buyer.email);
  if (input.customerId === undefined) {
    const [only, ...others] = linked;
    if (!only || others.length > 0) {
      throw new AppError(
        "invalid_request",
        defineMessage("customerId: choose the company you are buying for, or companyName for a new one"),
        {},
        { setting: "customerId" },
      );
    }
    return only.customerId;
  }
  const chosen = linked.find((contact) => contact.customerId === input.customerId);
  if (!chosen) {
    throw new AppError("not_found", defineMessage("customer not found"));
  }
  if (linked.length > 1 && chosen.portalRole !== "manager") {
    throw new AppError("portal_forbidden", defineMessage("your contact cannot buy for this company"));
  }
  return chosen.customerId;
}

export async function purgeStoreSessions(deps: Pick<Deps, "db" | "now">) {
  const now = deps.now();
  const sessions = await deps.db
    .delete(storeSessions)
    .where(lt(storeSessions.expiresAt, now))
    .returning({ id: storeSessions.id });
  const links = await deps.db
    .delete(storeMagicLinks)
    .where(or(lt(storeMagicLinks.expiresAt, now), lt(storeMagicLinks.usedAt, now)))
    .returning({ tokenHash: storeMagicLinks.tokenHash });
  return sessions.length + links.length;
}
