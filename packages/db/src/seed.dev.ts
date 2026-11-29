import { createOTP } from "@better-auth/utils/otp";
import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { newId } from "@marquekey/platform/ids";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { ROLES } from "@marquekey/platform/roles";
import { generateSecret, hashLicenseKey } from "@marquekey/platform/secrets";
import { SECONDS } from "@marquekey/platform/time";
import { generateRandomString, hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "postgres";
import { productFeatures, productLimits } from "./catalog/catalog.schema.ts";
import { singleConnection } from "./client.ts";
import { contacts, customers } from "./customers/customers.schema.ts";
import { licenseCommercial } from "./license-commercial/license-commercial.schema.ts";
import { licenseKeys, licenses } from "./licenses/licenses.schema.ts";
import { memberships } from "./members/members.schema.ts";
import { planEntitlements, plans } from "./plans/plans.schema.ts";
import { productModes, products } from "./products/products.schema.ts";
import { assertLocalDatabase } from "./reset.ts";
import { storeSettings } from "./store-settings/store-settings.schema.ts";
import { twoFactors } from "./two-factors/two-factors.schema.ts";
import { accounts, users } from "./users/users.schema.ts";
import { vendors } from "./vendors/vendors.schema.ts";

const RECOVERY_CODES = 10;
const TOTP_ISSUER = "Marquekey";
const SEED_MODE = "test";
const LICENSE_KEY_PREFIX = KEY_PREFIXES.licenseKeyTest.prefix;
const VISIBLE_KEY_LENGTH = 4;

export const DEV_VENDOR = { name: "Acme", slug: "acme" } as const;
export const DEV_PRODUCTS = [
  { slug: "acme-server", name: "Acme Server" },
  { slug: "acme-desktop", name: "Acme Desktop" },
  { slug: "acme-ai", name: "Acme AI" },
] as const;
export const DEV_CUSTOMERS = [
  { name: "Blue Harbor Labs", contact: "ops@blueharbor.example" },
  { name: "Granite Systems", contact: "it@granite.example" },
] as const;

export type SeedDevOptions = { now: Date; sessionSecret: string };

export type OwnerCredentials = {
  email: string;
  password: string;
  totpSecret: string;
  totpUri: string;
  recoveryCodes: string[];
};

export type SeededLicense = {
  licenseId: string;
  productId: string;
  planId: string;
  customerId: string;
  licenseKey: string;
};

export type SeedDevResult =
  | { seeded: true; vendorId: string; owner: OwnerCredentials; licenses: SeededLicense[] }
  | { seeded: false; vendorId: string };

async function ownerCredentials(email: string, sessionSecret: string) {
  const totpSecret = generateRandomString(32);
  const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => generateRandomString(10, "a-z", "0-9"));
  const credentials: OwnerCredentials = {
    email,
    password: generateRandomString(24),
    totpSecret,
    totpUri: createOTP(totpSecret).url(TOTP_ISSUER, email),
    recoveryCodes,
  };
  return {
    credentials,
    passwordHash: await hashPassword(credentials.password),
    sealedSecret: await symmetricEncrypt({ key: sessionSecret, data: totpSecret }),
    sealedCodes: await symmetricEncrypt({ key: sessionSecret, data: JSON.stringify(recoveryCodes) }),
  };
}

export async function seedDev(sql: Sql, options: SeedDevOptions): Promise<SeedDevResult> {
  const db = drizzle(sql);
  const [existing] = await db.select({ id: vendors.id }).from(vendors).where(eq(vendors.slug, DEV_VENDOR.slug));
  if (existing) {
    return { seeded: false, vendorId: existing.id };
  }
  const { now } = options;
  const vendorId = newId("ven_", now);
  const people = ROLES.map((role) => ({ role, id: newId("usr_", now), email: `${role}@${DEV_VENDOR.slug}.example` }));
  const ownerEmail = `owner@${DEV_VENDOR.slug}.example`;
  const owner = await ownerCredentials(ownerEmail, options.sessionSecret);
  const seededLicenses: SeededLicense[] = [];
  const starters: { productId: string; planId: string }[] = [];
  await db.transaction(async (tx) => {
    await tx.insert(vendors).values({ id: vendorId, ...DEV_VENDOR });
    await tx.insert(users).values(
      people.map((person) => ({
        id: person.id,
        name: `Acme ${person.role}`,
        email: person.email,
        emailVerified: true,
        isInstanceOperator: person.role === "owner",
        twoFactorEnabled: person.role === "owner",
        locale: "en",
      })),
    );
    const ownerId = people.find((person) => person.role === "owner")?.id ?? "";
    await tx.insert(accounts).values({
      id: newId("lgn_", now),
      accountId: ownerId,
      providerId: "credential",
      userId: ownerId,
      password: owner.passwordHash,
    });
    await tx.insert(twoFactors).values({
      id: newId("tfa_", now),
      userId: ownerId,
      secret: owner.sealedSecret,
      backupCodes: owner.sealedCodes,
      verified: true,
    });
    await tx
      .insert(memberships)
      .values(people.map((person) => ({ id: newId("mem_", now), vendorId, userId: person.id, role: person.role })));
    for (const product of DEV_PRODUCTS) {
      const productId = newId("prod_", now);
      await tx.insert(products).values({ id: productId, vendorId, ...product, defaultLocale: "en" });
      await tx.insert(productModes).values(LIVE_OR_TEST_MODES.map((mode) => ({ vendorId, productId, mode })));
      await tx.insert(storeSettings).values(LIVE_OR_TEST_MODES.map((mode) => ({ vendorId, productId, mode })));
      await tx.insert(productFeatures).values(
        ["reports", "exports", "sso"].map((key) => ({
          vendorId,
          productId,
          key,
          labels: { en: key.charAt(0).toUpperCase() + key.slice(1) },
        })),
      );
      await tx
        .insert(productLimits)
        .values({ vendorId, productId, key: "seats", unit: "users", labels: { en: "Seats" } });
      const starter = newId("plan_", now);
      const business = newId("plan_", now);
      const plan = {
        vendorId,
        productId,
        mode: SEED_MODE,
        documentSeconds: 30 * SECONDS.day,
        graceSeconds: 14 * SECONDS.day,
      };
      await tx.insert(plans).values([
        { ...plan, id: starter, slug: "starter", name: "Starter", maxActivations: 1 },
        { ...plan, id: business, slug: "business", name: "Business", maxActivations: 3 },
      ]);
      starters.push({ productId, planId: starter });
      const entitlement = { vendorId, productId, mode: SEED_MODE };
      await tx.insert(planEntitlements).values([
        { ...entitlement, planId: starter, kind: "feature", key: "reports" },
        { ...entitlement, planId: starter, kind: "limit", key: "seats", value: 5 },
        { ...entitlement, planId: business, kind: "wildcard", key: "*" },
      ]);
    }
    const customerIds: string[] = [];
    for (const customer of DEV_CUSTOMERS) {
      const customerId = newId("cus_", now);
      customerIds.push(customerId);
      await tx.insert(customers).values({ id: customerId, vendorId, mode: SEED_MODE, name: customer.name });
      await tx.insert(contacts).values({
        id: newId("con_", now),
        vendorId,
        mode: SEED_MODE,
        customerId,
        email: customer.contact,
        locale: "en",
        portalRole: "manager",
      });
    }
    const customerId = customerIds[0] ?? "";
    for (const { productId, planId } of starters) {
      const licenseId = newId("lic_", now);
      const licenseKey = generateSecret(LICENSE_KEY_PREFIX);
      const license = { vendorId, productId, mode: SEED_MODE };
      await tx
        .insert(licenses)
        .values({ ...license, id: licenseId, customerId, planId, status: "active", term: "perpetual" });
      await tx
        .insert(licenseCommercial)
        .values({ ...license, licenseId, channel: "sales", supportLevelKey: "community", currency: "usd" });
      await tx.insert(licenseKeys).values({
        ...license,
        id: newId("lkey_", now),
        licenseId,
        keyHash: hashLicenseKey(licenseKey),
        keyPrefix: licenseKey.slice(0, LICENSE_KEY_PREFIX.length + VISIBLE_KEY_LENGTH),
      });
      seededLicenses.push({ licenseId, productId, planId, customerId, licenseKey });
    }
  });
  return { seeded: true, vendorId, owner: owner.credentials, licenses: seededLicenses };
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  const sessionSecret = process.env.MARQUEKEY_SESSION_SECRET;
  if (!url || !sessionSecret) {
    throw new Error("DATABASE_URL and MARQUEKEY_SESSION_SECRET are required");
  }
  assertLocalDatabase(url, "seed:dev");
  const sql = singleConnection(url);
  try {
    const result = await seedDev(sql, { now: new Date(), sessionSecret });
    if (!result.seeded) {
      console.log(`vendor ${DEV_VENDOR.slug} already seeded (${result.vendorId})`);
    } else {
      console.log(`seeded vendor ${result.vendorId}`);
      console.log(`owner: ${result.owner.email}`);
      console.log(`password: ${result.owner.password}`);
      console.log(`authenticator app: ${result.owner.totpUri}`);
      console.log(`recovery codes: ${result.owner.recoveryCodes.join(" ")}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
