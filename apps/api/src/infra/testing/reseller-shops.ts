import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { contacts } from "@marquekey/db/customers";
import { makeBrand, makeBrandAsset, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeEmailSender } from "@marquekey/db/testing/email-templates.factory";
import { createFixtureContext, type FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";
import { makeStoreCustomer, makeStoreSession } from "@marquekey/db/testing/store-users.factory";
import { vendors } from "@marquekey/db/vendors";
import { hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { DEFAULT_COLORS } from "../../brand/brand.palette.ts";
import { withLicense } from "../../licenses/testing/licenses.fixtures.ts";
import { createOutboundHttp, outboundLimits, publicOutboundNetwork } from "../outbound-http.ts";
import type { Harness, TestPrincipal } from "../testing.ts";

const VENDOR_LOGO = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Northwind</title><rect width="10" height="10"/></svg>',
);
const SESSION_DAYS = 30;

const SMTP_HOSTS: Record<string, string[]> = { "smtp.northwind.test": ["93.184.216.34"] };

export const BUYER_TOKEN = "globexbuyersession";

export function reachVendorSmtp(harness: Harness) {
  harness.deps.outbound = createOutboundHttp({
    ...publicOutboundNetwork({
      blockedAddresses: () => [],
      plainHttpAllowlist: [],
      limits: () => outboundLimits(harness.db),
    }),
    resolve: async (hostname) => SMTP_HOSTS[hostname] ?? [],
  });
}

export function resellerStripeKey(name: string): string {
  return `rk_test_${name.slice(0, 6)}0001${"x".repeat(24)}`;
}

export interface Partner {
  id: string;
  host: string;
  slug: string;
  brandId: string;
  planId: string;
  storePlanId: string;
  connectionId: string;
  customerId: string;
  licenseId: string;
  licenseKey: string;
  admin: TestPrincipal;
  ctx: FixtureContext;
}

export function resellerShops(harness: Harness) {
  let seeds = 0;

  async function ok<T>(principal: TestPrincipal, method: string, path: string, body?: unknown): Promise<T> {
    const response = await harness.request(principal, method, path, body);
    expect([response.status, response.status < 300 ? "" : response.text]).toEqual([method === "POST" ? 201 : 200, ""]);
    return response.json as T;
  }

  async function vendor() {
    const setup = await withLicense(harness);
    seeds += 1;
    const slug = `northwind-${seeds}`;
    await harness.db.update(vendors).set({ name: "Northwind Tools", slug }).where(eq(vendors.id, setup.scope.vendorId));
    const ctx = createFixtureContext(harness.sql, { seed: `resellers-brand:vendor:${seeds}`, tenant: setup.scope });
    const brand = await makeBrand(ctx, {
      name: "Northwind",
      legalName: "Northwind Tools Ltd",
      supportEmail: "help@northwind.test",
      supportUrl: "https://help.northwind.test",
    });
    await makeBrandAsset(ctx, {
      brand,
      contentType: "image/svg+xml",
      bytes: VENDOR_LOGO,
      sha256: createHash("sha256").update(VENDOR_LOGO).digest("hex"),
      size: VENDOR_LOGO.length,
    });
    await makeBrandDomain(ctx, {
      brand,
      host: `shop-${seeds}.northwind.test`,
      status: "verified",
      verifiedAt: harness.clock.now(),
    });
    await makeEmailSender(ctx, {
      fromAddress: "billing@northwind.test",
      fromName: "Northwind Billing",
      host: "smtp.northwind.test",
      port: 587,
      security: "starttls",
    });
    await makeStoreSettings(ctx, {
      storeEnabled: true,
      checkoutEnabled: true,
      portalEnabled: true,
      contactSalesEnabled: true,
      pricingModels: ["plans", "calculator"],
    });
    return { ...setup, ctx, brandId: brand.id, storeHost: `shop-${seeds}.northwind.test` };
  }

  const connectWith = (secretKey: string) => async (admin: TestPrincipal) => {
    const connected = await ok<{ connection: { id: string } }>(admin, "POST", "/v1/stripe/connections", { secretKey });
    return connected.connection.id;
  };

  async function partner(
    setup: Vendor,
    name = "Globex",
    connect: (admin: TestPrincipal) => Promise<string> = connectWith(resellerStripeKey(name)),
  ): Promise<Partner> {
    seeds += 1;
    const created = await ok<{ id: string }>(setup.owner, "POST", "/v1/resellers", {
      productId: setup.scope.productId,
      slug: `globex-${seeds}`,
      name: `${name} Partners`,
      topology: "tenant",
      contactEmail: `sales@${name.toLowerCase()}.test`,
      ceiling: { features: ["*"], limits: {}, mac: 10 },
    });
    const issued = await harness.request(setup.owner, "POST", `/v1/resellers/${created.id}/issuers`);
    expect(issued.status).toBe(200);
    const ctx = createFixtureContext(harness.sql, {
      seed: `resellers-brand:partner:${created.id}`,
      tenant: { ...setup.scope, resellerId: created.id },
    });
    const { host } = await makeProductHost(ctx, {
      host: `licenses-${seeds}.${name.toLowerCase()}.test`,
      verifiedAt: harness.clock.now(),
    });
    const admin: TestPrincipal = {
      vendorId: setup.scope.vendorId,
      mode: "test",
      resellerId: created.id,
      credential: "cookie",
      resellerRole: "reseller_admin",
    };
    const brand = await ok<{ id: string }>(admin, "POST", "/v1/brands", {
      name,
      colors: DEFAULT_COLORS,
      legalName: `${name} Partners Ltd`,
      supportEmail: `care@${name.toLowerCase()}.test`,
    });
    const brandRow = { id: brand.id, vendorId: setup.scope.vendorId, name, colors: DEFAULT_COLORS };
    await makeBrandAsset(ctx, { brand: brandRow });
    await makeBrandAsset(ctx, { brand: brandRow, kind: "favicon" });
    const plan = await ok<{ id: string }>(admin, "POST", "/v1/plans", {
      productId: setup.scope.productId,
      slug: `team-${seeds}`,
      name: `${name} Team`,
      features: ["reports"],
      limits: {},
      maxActivations: 3,
    });
    await ok(admin, "POST", "/v1/prices", {
      productId: setup.scope.productId,
      kind: "plan",
      planId: plan.id,
      monthlyAmount: 4900,
    });
    const storePlan = await ok<{ id: string }>(admin, "POST", "/v1/store-plans", {
      productId: setup.scope.productId,
      planId: plan.id,
      nameLabels: { en: `${name} Team` },
      isPublished: true,
    });
    const connectionId = await connect(admin);
    const customer = await ok<{ id: string }>(admin, "POST", "/v1/customers", {
      name: "Contoso",
      contacts: [{ email: `buyer@${name.toLowerCase()}-client.test`, name: "Ada" }],
    });
    await harness.db.update(contacts).set({ portalRole: "manager" }).where(eq(contacts.customerId, customer.id));
    const sold = await ok<{ license: { id: string }; licenseKey: string }>(admin, "POST", "/v1/licenses", {
      planId: plan.id,
      customerId: customer.id,
      term: "perpetual",
    });
    const storeCustomer = await makeStoreCustomer(ctx, { email: `buyer@${name.toLowerCase()}-client.test` });
    await makeStoreSession(ctx, {
      storeCustomer,
      tokenHash: hashSecret(`${BUYER_TOKEN}${created.id}`),
      expiresAt: addDays(harness.clock.now(), SESSION_DAYS),
    });
    const product = await ok<{ slug: string }>(setup.owner, "GET", `/v1/products/${setup.scope.productId}`);
    return {
      id: created.id,
      host,
      slug: product.slug,
      brandId: brand.id,
      planId: plan.id,
      storePlanId: storePlan.id,
      connectionId,
      customerId: customer.id,
      licenseId: sold.license.id,
      licenseKey: sold.licenseKey,
      admin,
      ctx,
    };
  }

  return { ok, vendor, partner, connectWith };
}

export type ResellerShops = ReturnType<typeof resellerShops>;
export type Vendor = Awaited<ReturnType<ResellerShops["vendor"]>>;
