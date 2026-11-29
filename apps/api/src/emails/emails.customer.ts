import { portalUrls, storeUrls } from "@marquekey/contracts/public";
import { contacts } from "@marquekey/db/customers";
import type { licenses } from "@marquekey/db/licenses";
import { storeSettings } from "@marquekey/db/store-settings";
import type { ApiMessage } from "@marquekey/i18n";
import type { EmailKey } from "@marquekey/i18n/emails";
import { testOrLive } from "@marquekey/platform/modes";
import { and, asc, eq, sql } from "drizzle-orm";
import { hasEvent, recordEvent } from "../audit/audit.service.ts";
import type { ContactRow } from "../customers/customers.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { siteBases } from "../links/links.urls.ts";
import { productForDocument } from "../products/products.service.ts";
import { enqueueTemplatedEmail } from "./emails.queue.ts";

type LicenseRow = typeof licenses.$inferSelect;

export interface LicenseMailContext {
  license: LicenseRow;
  mode: "live" | "test";
  productName: string;
  storeUrl: string;
  portalUrl: string;
  switches: { isSold: boolean; canBuy: boolean; hasPortal: boolean; hasContact: boolean };
  slug: string;
}

export async function licenseMailContext(tx: Tx, deps: Deps, license: LicenseRow): Promise<LicenseMailContext | null> {
  const mode = testOrLive(license.mode);
  const product = await productForDocument(tx, license.vendorId, license.productId);
  if (!product) {
    return null;
  }
  const site = {
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    productId: license.productId,
    mode,
    brandId: null,
    servesStore: false,
    portalPath: null,
  };
  const bases = await siteBases({ ...deps, db: tx }, site, "");
  const [settings] = await tx
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, license.vendorId),
        eq(storeSettings.productId, license.productId),
        eq(storeSettings.mode, license.mode),
      ),
    );
  const isSold = settings?.storeEnabled === true;
  const hasPortal = settings?.portalEnabled === true;
  return {
    license,
    mode,
    productName: product.name,
    slug: product.slug,
    storeUrl: storeUrls(bases.store, product.slug, mode).plans,
    portalUrl: hasPortal ? portalUrls(bases.portal, product.slug, mode).license(license.id) : "",
    switches: {
      isSold,
      canBuy: isSold && settings?.checkoutEnabled === true,
      hasPortal,
      hasContact: settings?.contactSalesEnabled === true,
    },
  };
}

export async function managersOf(tx: Tx, license: Pick<LicenseRow, "vendorId" | "mode" | "customerId">) {
  return tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.vendorId, license.vendorId),
        eq(contacts.mode, license.mode),
        eq(contacts.customerId, license.customerId),
        eq(contacts.portalRole, "manager"),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
}

export async function buyerContactsOf(
  tx: Tx,
  license: Pick<LicenseRow, "vendorId" | "mode" | "customerId">,
  email: string | null,
) {
  const all = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.vendorId, license.vendorId),
        eq(contacts.mode, license.mode),
        eq(contacts.customerId, license.customerId),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  const own = email === null ? [] : all.filter((contact) => contact.email.toLowerCase() === email.toLowerCase());
  return own.length > 0 ? own : all;
}

export interface CustomerMail {
  key: EmailKey;
  recipients: readonly ContactRow[];
  values: (contact: ContactRow) => Record<string, string>;
  actions?: readonly { label: ApiMessage; url: string }[];
  origin?: string | null;
}

export async function sendCustomerMail(tx: Tx, deps: Deps, context: LicenseMailContext, mail: CustomerMail) {
  const { license } = context;
  for (const contact of mail.recipients) {
    await enqueueTemplatedEmail(tx, deps, {
      key: mail.key,
      to: contact.email,
      locale: contact.locale,
      vendor: { id: license.vendorId, mode: context.mode },
      resellerId: license.resellerId,
      productId: license.productId,
      origin: mail.origin ?? new URL(context.storeUrl).origin,
      values: {
        "customer.name": contact.name ?? contact.email,
        "product.name": context.productName,
        ...mail.values(contact),
      },
      actions: mail.actions,
    });
  }
}

export async function sendCustomerMailOnce(
  tx: Tx,
  deps: Deps,
  context: LicenseMailContext,
  ref: string,
  mail: CustomerMail,
): Promise<boolean> {
  const { license } = context;
  const data = { key: mail.key, licenseId: license.id, ref };
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`customer_email:${license.vendorId}:${license.id}:${mail.key}:${ref}`}, 0))`,
  );
  if (await hasEvent(tx, { vendorId: license.vendorId, action: "customer_email.sent", data })) {
    return false;
  }
  const at = deps.now();
  await recordEvent(
    tx,
    { type: "system" },
    {
      action: "customer_email.sent",
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      at,
      licenseId: license.id,
      customerId: license.customerId,
      resellerId: license.resellerId,
      data,
    },
  );
  await sendCustomerMail(tx, deps, context, mail);
  return true;
}
