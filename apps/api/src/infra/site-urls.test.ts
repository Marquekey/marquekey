import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { plans } from "@marquekey/db/plans";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { vendors } from "@marquekey/db/vendors";
import { and, eq } from "drizzle-orm";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { defaultSiteBases } from "./site-urls.ts";
import { fixtureContextOf } from "./testing/fixtures.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("site_urls");
const random = seededRandom("site_urls");
let hosts = 0;

async function vendorProduct(settings: { portalEnabled?: boolean } = {}) {
  const vendorId = fixtureId(random, "ven_");
  const product = await storeProduct(harness, vendorId, settings);
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  const ctx = fixtureContextOf(harness, "site-urls", { vendorId, productId: product.productId, mode: "test" });
  const site = { vendorId, resellerId: null, brandId: null, productId: product.productId, mode: "test" as const };
  const shown = await harness.request(product.owner, "GET", `/v1/products/${product.productId}`);
  const slug = (shown.json as { slug: string }).slug;
  return { ...product, vendorId, vendorSlug: vendor?.slug ?? "", slug, ctx, site };
}

async function addProductHost(vendorId: string, productId: string) {
  const host = `app-${hosts++}.site-urls.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId,
    productId,
    mode: null,
    host,
    source: "txt",
    verificationToken: `marquekey-verify=site${hosts}`,
    verifiedAt: harness.clock.now(),
  });
  return host;
}

test("the store and portal bases fall back to /s and /p of the public URL, then to the product host, then to brand domains", async () => {
  const v = await vendorProduct();
  const bases = () => defaultSiteBases(harness.deps, harness.db, v.site);
  expect(await bases()).toEqual({
    store: `http://localhost/s/${v.vendorSlug}`,
    portal: `http://localhost/p/${v.vendorSlug}`,
  });
  const host = await addProductHost(v.vendorId, v.productId);
  expect(await bases()).toEqual({ store: `http://${host}`, portal: `http://${host}/portal` });
  const brand = await makeBrand(v.ctx, { isDefault: true });
  const portal = await makeBrandDomain(v.ctx, {
    brand,
    purpose: "portal",
    status: "verified",
    verifiedAt: harness.clock.now(),
  });
  expect(await bases()).toEqual({ store: `http://${host}`, portal: `http://${portal.host}` });
  const store = await makeBrandDomain(v.ctx, {
    brand,
    purpose: "store",
    status: "verified",
    verifiedAt: harness.clock.now(),
  });
  expect(await bases()).toEqual({ store: `http://${store.host}`, portal: `http://${portal.host}` });
});

async function sentKeyEmail(portalEnabled: boolean) {
  const v = await vendorProduct({ portalEnabled });
  const customer = await makeCustomer(v.ctx, { name: "Initrode" });
  await makeContact(v.ctx, { customer, email: `key-${hosts++}@example.test`, portalRole: "manager" });
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, v.planId));
  if (!plan) {
    throw new Error("no plan");
  }
  const license = await makeLicense(v.ctx, { plan, customer });
  const sent = await harness.request(v.owner, "POST", `/v1/licenses/${license.id}/send-key`);
  expect(sent.status).toBe(200);
  const [row] = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, v.vendorId));
  if (!row) {
    throw new Error("no email");
  }
  const payload = await harness.deps.secrets.open(
    harness.db,
    { vendorId: v.vendorId },
    row.payloadEnc,
    `email_outbox:${row.id}`,
  );
  const [settings] = await harness.db
    .select({ portalEnabled: storeSettings.portalEnabled })
    .from(storeSettings)
    .where(and(eq(storeSettings.productId, v.productId), eq(storeSettings.mode, "test")));
  expect(settings?.portalEnabled).toBe(portalEnabled);
  return { v, license, email: JSON.parse(payload) as { text: string; html: string } };
}

test("the license key email links the license in the portal of the vendor and drops the line when the portal is off", async () => {
  const on = await sentKeyEmail(true);
  const url = `http://localhost/test/p/${on.v.vendorSlug}/${on.v.slug}/licenses/${on.license.id}`;
  expect(on.email.text).toContain(url);
  expect(on.email.html).toContain(`href="${url}"`);
  const off = await sentKeyEmail(false);
  expect(off.email.text).toContain("mk_lic_test_");
  expect(off.email.text).not.toContain("portal");
  expect(off.email.html).not.toContain("portal");
  expect(off.email.html).not.toContain('href="#"');
});
