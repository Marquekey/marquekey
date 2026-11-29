import { portalUrls } from "@marquekey/contracts/public";
import type { Db, Tx } from "@marquekey/db";
import { licenseKeys, licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { isEnvironmentMode, testOrLive } from "@marquekey/platform/modes";
import { generateSecret, hashLicenseKey } from "@marquekey/platform/secrets";
import { and, eq } from "drizzle-orm";
import { type RecordedEvent, recordEvent, recordForPrincipal } from "../audit/audit.service.ts";
import { type ContactRow, contactsOf } from "../customers/customers.service.ts";
import type { Actor, BaseDeps, Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueTemplatedEmail } from "../infra/mailer.ts";
import { defaultSiteBases, portalEnabled } from "../infra/site-urls.ts";
import { productForDocument } from "../products/products.service.ts";
import type { LicenseRow } from "./licenses.documents.ts";
import { overridesFor } from "./licenses.terms.ts";
import { assertNotRevoked, licenseEventBase, licenseView, ownedLicense } from "./licenses.view.ts";

const VISIBLE_PREFIX_LENGTH = 4;

export interface NewKey {
  secret: string;
  hash: string;
  prefix: string;
}

export function newLicenseKey(mode: string): NewKey {
  const prefix = mode === "live" ? "mk_lic_live_" : "mk_lic_test_";
  const secret = generateSecret(prefix);
  return { secret, hash: hashLicenseKey(secret), prefix: secret.slice(0, prefix.length + VISIBLE_PREFIX_LENGTH) };
}

export async function insertCurrentKey(tx: Tx, license: LicenseRow, key: Pick<NewKey, "hash" | "prefix">, now: Date) {
  await tx.insert(licenseKeys).values({
    id: newId("lkey_", now),
    vendorId: license.vendorId,
    productId: license.productId,
    mode: license.mode,
    licenseId: license.id,
    keyHash: key.hash,
    keyPrefix: key.prefix,
    status: "current",
    createdAt: now,
  });
}

export async function insertImportedKey(tx: Tx, license: LicenseRow, keyHash: string, now: Date) {
  await insertCurrentKey(tx, license, { hash: keyHash, prefix: "" }, now);
}

type Recorder = (event: RecordedEvent) => Promise<unknown>;

async function rotateAndRecord(tx: Tx, record: Recorder, license: LicenseRow, now: Date): Promise<NewKey> {
  assertNotRevoked(license);
  const key = newLicenseKey(license.mode);
  const [previous] = await tx
    .update(licenseKeys)
    .set({ status: "rotated" })
    .where(and(eq(licenseKeys.licenseId, license.id), eq(licenseKeys.status, "current")))
    .returning({ prefix: licenseKeys.keyPrefix });
  await insertCurrentKey(tx, license, key, now);
  await record({
    action: "license.key_rotated",
    ...licenseEventBase(license, now),
    data: { licenseId: license.id, previousPrefix: previous?.prefix ?? "", keyPrefix: key.prefix },
  });
  return key;
}

export async function emailLicenseKey(
  tx: Tx,
  deps: Deps,
  license: LicenseRow,
  contacts: readonly ContactRow[],
  secret: string,
) {
  const product = await productForDocument(tx, license.vendorId, license.productId);
  const mode = testOrLive(license.mode);
  const owner = {
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    brandId: null,
    productId: license.productId,
    mode,
  };
  const bases = await defaultSiteBases(deps, tx, owner);
  const portal =
    product && !isEnvironmentMode(license.mode) && (await portalEnabled(tx, owner))
      ? portalUrls(bases.portal, product.slug, mode).license(license.id)
      : "";
  for (const contact of contacts) {
    await enqueueTemplatedEmail(tx, deps, {
      key: "license_key",
      to: contact.email,
      locale: contact.locale,
      vendor: { id: license.vendorId, mode },
      resellerId: license.resellerId,
      productId: license.productId,
      origin: bases.store,
      values: {
        "customer.name": contact.name ?? contact.email,
        "product.name": product?.name ?? "",
        "license.key": secret,
        "portal.url": portal,
      },
    });
  }
}

export async function rotateLicenseKey(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const license = await ownedLicense(tx, principal, id, "update");
    const key = await rotateAndRecord(tx, (event) => recordForPrincipal(tx, principal, event), license, now);
    return {
      license: licenseView(license, key.prefix, await overridesFor(tx, license)),
      licenseKey: key.secret,
    };
  });
}

export async function sendLicenseKey(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const license = await ownedLicense(tx, principal, id, "update");
    const recipients = await contactsOf(tx, license, license.customerId);
    if (recipients.length === 0) {
      throw new AppError("no_contacts", defineMessage("the customer has no contacts"));
    }
    const key = await rotateAndRecord(tx, (event) => recordForPrincipal(tx, principal, event), license, now);
    await emailLicenseKey(tx, deps, license, recipients, key.secret);
    await recordForPrincipal(tx, principal, {
      action: "license.key_sent",
      ...licenseEventBase(license, now),
      data: { licenseId: license.id, contactIds: recipients.map((contact) => contact.id) },
    });
    return {
      license: licenseView(license, key.prefix, await overridesFor(tx, license)),
      sentTo: recipients.map((contact) => contact.email),
    };
  });
}

export async function sendLicenseKeyAs(
  tx: Tx,
  deps: Deps,
  actor: Actor,
  license: LicenseRow,
  recipients: readonly ContactRow[],
) {
  const now = deps.now();
  const key = await rotateAndRecord(tx, (event) => recordEvent(tx, actor, event), license, now);
  await emailLicenseKey(tx, deps, license, recipients, key.secret);
  await recordEvent(tx, actor, {
    action: "license.key_sent",
    ...licenseEventBase(license, now),
    data: { licenseId: license.id, contactIds: recipients.map((contact) => contact.id) },
  });
}

export async function vendorOfCurrentKey(db: Db | Tx, keyHash: string): Promise<string | null> {
  const [found] = await db
    .select({ vendorId: licenseKeys.vendorId })
    .from(licenseKeys)
    .where(and(eq(licenseKeys.keyHash, keyHash), eq(licenseKeys.status, "current")));
  return found?.vendorId ?? null;
}

export async function licenseOfCurrentKey(db: Db | Tx, keyHash: string): Promise<LicenseRow | null> {
  const [found] = await db
    .select({ license: licenses })
    .from(licenseKeys)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, licenseKeys.vendorId),
        eq(licenses.productId, licenseKeys.productId),
        eq(licenses.mode, licenseKeys.mode),
        eq(licenses.id, licenseKeys.licenseId),
      ),
    )
    .where(and(eq(licenseKeys.keyHash, keyHash), eq(licenseKeys.status, "current")));
  return found?.license ?? null;
}

export async function isCurrentKey(tx: Tx, license: LicenseRow, keyHash: string): Promise<boolean> {
  const [key] = await tx
    .select({ id: licenseKeys.id })
    .from(licenseKeys)
    .where(
      and(
        eq(licenseKeys.vendorId, license.vendorId),
        eq(licenseKeys.licenseId, license.id),
        eq(licenseKeys.keyHash, keyHash),
        eq(licenseKeys.status, "current"),
      ),
    );
  return key !== undefined;
}
