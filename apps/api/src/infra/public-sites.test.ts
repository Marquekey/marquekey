import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { plans } from "@marquekey/db/plans";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { fixtureContextOf } from "./testing/fixtures.ts";
import { type TestResponse, useHarness } from "./testing.ts";

const harness = useHarness("public_sites");
const random = seededRandom("public_sites");
const ORIGIN = "http://localhost";

async function vendorSite() {
  const vendorId = fixtureId(random, "ven_");
  const product = await storeProduct(harness, vendorId, { storeEnabled: true, portalEnabled: true });
  const priced = await harness.request(product.owner, "POST", "/v1/prices", {
    productId: product.productId,
    kind: "plan",
    planId: product.planId,
    monthlyAmount: 4900,
  });
  expect(priced.status).toBe(201);
  const preset = await harness.request(product.owner, "POST", "/v1/store-plans", {
    productId: product.productId,
    planId: product.planId,
    nameLabels: { en: "Pro" },
    isPublished: true,
  });
  expect(preset.status).toBe(201);
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  const shown = await harness.request(product.owner, "GET", `/v1/products/${product.productId}`);
  return {
    ...product,
    vendorId,
    vendorSlug: vendor?.slug ?? "",
    slug: (shown.json as { slug: string }).slug,
    ctx: fixtureContextOf(harness, "public-sites", { vendorId, productId: product.productId, mode: "test" }),
  };
}

type Site = Awaited<ReturnType<typeof vendorSite>>;

function at(root: string) {
  return (method: string, path: string, body?: unknown, cookie?: string) =>
    harness.request(null, method, `${ORIGIN}${root}${path}`, body, {
      headers: { origin: ORIGIN, ...(cookie === undefined ? {} : { cookie }) },
    });
}

async function lastEmailText(vendorId: string): Promise<string> {
  const [row] = await harness.db.delete(emailOutbox).where(eq(emailOutbox.vendorId, vendorId)).returning();
  if (!row) {
    throw new Error("expected an email");
  }
  const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
  return JSON.parse(payload).text as string;
}

function sessionCookies(response: TestResponse) {
  return response.headers
    .getSetCookie()
    .filter((line) => line.startsWith("mk_store_test="))
    .map((line) => ({ value: line.split(";")[0] ?? "", path: /Path=([^;]+)/.exec(line)?.[1] }));
}

async function licenseFor(site: Site, email: string) {
  const customer = await makeCustomer(site.ctx, { name: "Initrode" });
  await makeContact(site.ctx, { customer, email, portalRole: "manager" });
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, site.planId));
  if (!plan) {
    throw new Error("no plan");
  }
  return makeLicense(site.ctx, { plan, customer });
}

async function signIn(site: Site, email: string) {
  const store = at(`/test/s/${site.vendorSlug}`);
  expect((await store("POST", "/v1/store/auth/magic-link", { email })).status).toBe(200);
  const text = await lastEmailText(site.vendorId);
  const link = new RegExp(`${ORIGIN}/test/s/${site.vendorSlug}/sign-in#token=(mk_ml_[A-Za-z0-9_-]+)`).exec(text);
  expect(link).not.toBeNull();
  const verified = await store("POST", "/v1/store/auth/magic-link/verify", { token: link?.[1] });
  expect(verified.status).toBe(200);
  return sessionCookies(verified);
}

test("a vendor without a domain sells, signs in and shows a license through /s and /p of the public host", async () => {
  const site = await vendorSite();
  const store = at(`/test/s/${site.vendorSlug}`);
  const catalog = await store("GET", `/v1/store/${site.slug}/catalog`);
  expect(catalog.status).toBe(200);
  expect((await store("GET", "/v1/store/products")).json).toMatchObject({ data: [{ slug: site.slug }] });
  const brand = await store("GET", "/v1/public/brand");
  expect(brand.status).toBe(200);
  const links = await store("GET", `/v1/public/links?product=${site.slug}`);
  expect(links.json).toMatchObject({
    storeUrl: `${ORIGIN}/test/s/${site.vendorSlug}/${site.slug}`,
    portalUrl: `${ORIGIN}/test/p/${site.vendorSlug}/${site.slug}`,
  });
  const license = await licenseFor(site, "buyer@example.test");
  const cookies = await signIn(site, "buyer@example.test");
  expect(cookies.map((cookie) => cookie.path)).toEqual([`/test/s/${site.vendorSlug}`, `/test/p/${site.vendorSlug}`]);
  const cookie = cookies[0]?.value ?? "";
  const portal = at(`/test/p/${site.vendorSlug}`);
  const shown = await portal("GET", `/v1/portal/licenses/${license.id}`, undefined, cookie);
  expect(shown.status).toBe(200);
  expect(shown.json).toMatchObject({ id: license.id });
  expect((await at(`/s/${site.vendorSlug}`)("GET", `/v1/store/${site.slug}/catalog`)).status).not.toBe(200);
  expect((await at("")("GET", `/v1/store/${site.slug}/catalog`)).status).toBe(404);
  expect((await at("/test/s/no-such-vendor")("GET", "/v1/store/products")).status).toBe(404);
});

test("two vendors on the public host never see each other's products, sessions or licenses", async () => {
  const first = await vendorSite();
  const second = await vendorSite();
  const license = await licenseFor(first, "shared@example.test");
  const cookie = (await signIn(first, "shared@example.test"))[0]?.value ?? "";
  const other = at(`/test/s/${second.vendorSlug}`);
  expect((await other("GET", `/v1/store/${first.slug}/catalog`)).status).toBe(404);
  expect((await other("GET", "/v1/store/me", undefined, cookie)).status).toBe(401);
  const otherPortal = at(`/test/p/${second.vendorSlug}`);
  const foreign = await otherPortal("GET", `/v1/portal/licenses/${license.id}`, undefined, cookie);
  expect([401, 404]).toContain(foreign.status);
  expect((await other("GET", "/v1/store/products")).json).toMatchObject({ data: [{ slug: second.slug }] });
  const options = await at(`/test/s/${first.vendorSlug}`)("GET", "/v1/store/auth/options");
  expect(options.json).toEqual({ socialProviders: [] });
  const social = await at(`/test/s/${first.vendorSlug}`)("GET", "/v1/store/auth/sign-in/google");
  expect(social.status).toBe(404);
});
