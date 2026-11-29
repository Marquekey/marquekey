import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { emailOutbox } from "@marquekey/db/emails";
import { instanceLicense } from "@marquekey/db/instance";
import { orders } from "@marquekey/db/orders";
import { resellers } from "@marquekey/db/resellers";
import { parseBundle } from "@marquekey/format/sign";
import { EMAIL_DEFAULTS, EMAIL_KEYS } from "@marquekey/i18n/emails";
import { eq } from "drizzle-orm";
import { activationFixtures, newInstance } from "../../activations/testing/activations.fixtures.ts";
import { createApp } from "../../app.ts";
import { enqueueTemplatedEmail } from "../../emails/emails.queue.ts";
import { SAMPLE_VALUES } from "../../emails/emails.render.ts";
import { sendQueuedEmails } from "../../emails/emails.send.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../../infra/client-ip.ts";
import type { App, Deps } from "../../infra/context.ts";
import { STORE_MODE_HEADER, TEST_PATH } from "../../infra/host-routing.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import type { FakeMail } from "../../infra/testing/mail.fake.ts";
import { BUYER_TOKEN, reachVendorSmtp, resellerShops, type Vendor } from "../../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import {
  BUILD_TIMEOUT,
  type Built,
  buildHostApps,
  headerFindings,
  mailFindings,
  rawMessage,
  shownBody,
  textFindings,
} from "../../infra/testing/whitelabel.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { writeInstanceSecret } from "../../instance-secrets/instance-secrets.service.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { sessionCookieName, storeSessionCookie } from "../../store-accounts/store-accounts.session.ts";

const CLIENT_IP = "198.51.100.7";
const STORE_PAGES = ["/", "/sign-in", "/licenses"];
const PRODUCT_PAGES = ["", "/buy", "/contact"];

const harness = useHarness("resellers_brand");
const fixtures = activationFixtures(harness);
const { ok, vendor, partner } = resellerShops(harness);
const mail = () => harness.deps.mail as FakeMail;
let stripe: FakeStripe;
let issuers: MarquekeyIssuer[] = [];

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
});

function leakPattern(setup: Vendor): RegExp {
  return new RegExp(`northwind|marquekey|${setup.scope.vendorId}`, "i");
}

interface Visitor {
  app: App;
  vendorId: string;
  host: string;
  resellerId: string;
  pattern: RegExp;
}

async function visit(visitor: Visitor, method: string, path: string, body?: unknown) {
  const cookie = storeSessionCookie(
    harness.deps,
    { vendorId: visitor.vendorId, mode: "test" },
    `${BUYER_TOKEN}${visitor.resellerId}`,
  );
  const response = await visitor.app.request(`http://${visitor.host}${path}`, {
    method,
    headers: {
      [CLIENT_IP_HEADER]: CLIENT_IP,
      origin: `http://${visitor.host}`,
      [STORE_MODE_HEADER]: "test",
      cookie: `${sessionCookieName("test")}=${cookie}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const where = `${method} ${path}`;
  return {
    status: response.status,
    text,
    findings: [
      ...headerFindings(visitor.pattern, where, response.headers),
      ...textFindings(visitor.pattern, where, shownBody(response.headers.get("content-type") ?? "", text)),
      ...(response.status >= 300 ? [`${where} answered ${response.status} ${text}`] : []),
    ],
  };
}

async function deliveredFindings(pattern: RegExp) {
  mail().sent.length = 0;
  await harness.db
    .update(emailOutbox)
    .set({ status: "pending", nextAttemptAt: harness.clock.now() })
    .where(eq(emailOutbox.status, "suppressed_test"));
  while ((await sendQueuedEmails(harness.deps)) > 0) {}
  const findings: string[] = [];
  for (const { mail: sent } of mail().sent) {
    findings.push(...mailFindings(pattern, sent, await rawMessage(sent)));
  }
  return { count: mail().sent.length, findings };
}

function decodedDocument(bundle: string): string {
  const parsed = parseBundle(bundle, "license+jwt");
  const payloads = [parsed.leaf, parsed.certificate].map((token) =>
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
  );
  return [bundle, ...payloads].join("\n");
}

async function lockedDeps(): Promise<Deps> {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  return { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
}

let built: Built;

beforeAll(async () => {
  reachVendorSmtp(harness);
  built = await buildHostApps();
}, BUILD_TIMEOUT);

afterAll(async () => {
  await Promise.all(Object.values(built?.roots ?? {}).map((root) => rm(root, { recursive: true, force: true })));
});

describe("a customer of a tenant reseller never sees the vendor nor Marquekey", () => {
  test(
    "the store and portal pages, their assets, the API, every email and the signed document",
    async () => {
      const setup = await vendor();
      const globex = await partner(setup);
      const licensed = {
        ...setup,
        license: { ...setup.license, id: globex.licenseId },
        licenseKey: globex.licenseKey,
      };
      const request = await fixtures.activationRequest(licensed, await newInstance());
      const activated = await harness.request(null, "POST", `http://${globex.host}/v1/instance/activate`, {
        request: request.token,
      });
      expect(activated.status).toBe(201);
      const bundle = (activated.json as { bundle: string }).bundle;
      const documentFindings = textFindings(leakPattern(setup), "document", decodedDocument(bundle));
      const leaf = JSON.parse(decodedDocument(bundle).split("\n")[1] ?? "{}") as { src?: string };
      expect(leaf.src).toBe(`https://${globex.host}`);
      await harness.db.transaction((tx) =>
        writeInstanceSecret(
          tx,
          harness.deps,
          "smtp",
          JSON.stringify({
            host: "smtp.instance.test",
            port: 587,
            security: "starttls",
            username: null,
            password: null,
            from: "Marquekey <noreply@marquekey.example>",
          }),
          harness.deps.now(),
        ),
      );
      const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
      const visitor: Visitor = {
        app,
        vendorId: setup.scope.vendorId,
        host: globex.host,
        resellerId: globex.id,
        pattern: leakPattern(setup),
      };
      const findings: string[] = [...documentFindings];
      const pages = [
        ...STORE_PAGES,
        ...PRODUCT_PAGES.map((page) => `/${globex.slug}${page}`),
        "/portal",
        "/portal/sign-in",
        `/portal/${globex.slug}/licenses/${globex.licenseId}`,
      ];
      const assets = new Set<string>();
      for (const page of pages) {
        const answer = await visit(visitor, "GET", `${TEST_PATH}${page}`);
        findings.push(...answer.findings);
        for (const [, reference = ""] of answer.text.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
          assets.add(reference);
        }
      }
      for (const path of assets) {
        findings.push(...(await visit(visitor, "GET", path)).findings);
      }
      const api = [
        "/v1/public/brand",
        `/v1/public/links?product=${globex.slug}`,
        `/v1/public/products/${globex.slug}/branding`,
        `/v1/public/products/${globex.slug}/catalog`,
        "/v1/store/products",
        `/v1/store/${globex.slug}/catalog`,
        "/v1/store/me",
        "/v1/portal/licenses",
        `/v1/portal/licenses/${globex.licenseId}`,
        "/brand/theme.css",
        "/brand/assets/logo-light",
      ];
      for (const path of api) {
        findings.push(...(await visit(visitor, "GET", path)).findings);
      }
      const brand = JSON.parse((await visit(visitor, "GET", "/v1/public/brand")).text) as Record<string, unknown>;
      expect(brand).toMatchObject({ name: "Globex", legalName: "Globex Partners Ltd", poweredBy: null });
      const catalog = JSON.parse((await visit(visitor, "GET", `/v1/store/${globex.slug}/catalog`)).text) as {
        plans: { id: string }[];
        calculator: unknown;
      };
      expect(catalog.plans.map((plan) => plan.id)).toEqual([globex.storePlanId]);
      expect(catalog.calculator).toBeNull();
      const links = JSON.parse((await visit(visitor, "GET", `/v1/public/links?product=${globex.slug}`)).text) as {
        storeUrl: string;
      };
      expect(new URL(links.storeUrl).host).toBe(globex.host);
      for (const [path, body] of [
        ["/v1/store/auth/magic-link", { email: `buyer@globex-client.test` }],
        [`/v1/portal/licenses/${globex.licenseId}/send-key`, undefined],
        [`/v1/public/products/${globex.slug}/sales-contacts`, { name: "Sam", email: "sam@prospect.test" }],
      ] as const) {
        findings.push(...(await visit(visitor, "POST", path, body)).findings);
      }
      await harness.db.transaction(async (tx) => {
        for (const locale of Object.keys(EMAIL_DEFAULTS)) {
          for (const key of EMAIL_KEYS) {
            await enqueueTemplatedEmail(tx, harness.deps, {
              key,
              to: `reader@globex-client.test`,
              locale,
              vendor: { id: setup.scope.vendorId, mode: "test" },
              resellerId: globex.id,
              productId: setup.scope.productId,
              origin: `http://${globex.host}`,
              values: SAMPLE_VALUES,
            });
          }
        }
      });
      const delivered = await deliveredFindings(visitor.pattern);
      expect(delivered.count).toBeGreaterThan(EMAIL_KEYS.length);
      expect(mail().sent.every(({ mail: sent }) => sent.from.address === "care@globex.test")).toBe(true);
      expect([...findings, ...delivered.findings]).toEqual([]);
    },
    BUILD_TIMEOUT,
  );
});

describe("a reseller sells in its own store with its own Stripe", () => {
  async function checkoutAt(
    app: { request: App["request"] },
    host: string,
    slug: string,
    resellerId: string,
    vendorId: string,
    storePlanId: string,
  ) {
    const cookie = storeSessionCookie(harness.deps, { vendorId, mode: "test" }, `${BUYER_TOKEN}${resellerId}`);
    return app.request(`http://${host}/v1/store/${slug}/checkout`, {
      method: "POST",
      headers: {
        origin: `http://${host}`,
        cookie: `${sessionCookieName("test")}=${cookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ storePlanId, interval: "P1M", instances: 1, companyName: "Initech" }),
    });
  }

  test("a new purchase opens a session on the reseller's connection and the order is the reseller's", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
    const response = await checkoutAt(
      app,
      globex.host,
      globex.slug,
      globex.id,
      setup.scope.vendorId,
      globex.storePlanId,
    );
    expect([response.status, await response.clone().text()]).toEqual([200, expect.any(String)]);
    const { orderId } = (await response.json()) as { orderId: string };
    const [order] = await harness.db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({ resellerId: globex.id, status: "pending" });
    expect(stripe.checkoutSessions).toHaveLength(1);
  });

  test("the vendor's store never lists nor sells a reseller plan", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
    const catalog = await app.request(`http://${setup.storeHost}/v1/store/${globex.slug}/catalog`, {
      headers: { [STORE_MODE_HEADER]: "test" },
    });
    expect(catalog.status).toBe(200);
    const plans = ((await catalog.json()) as { plans: { id: string }[] }).plans.map((plan) => plan.id);
    expect(plans).not.toContain(globex.storePlanId);
    const portal = await harness.request(
      null,
      "GET",
      `http://${setup.storeHost}/v1/portal/licenses/${globex.licenseId}`,
      undefined,
      { headers: { [STORE_MODE_HEADER]: "test" } },
    );
    expect(portal.status).toBeGreaterThanOrEqual(400);
  });

  test("a suspended reseller, or one without resellers.issuers, closes new purchases before Stripe", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const locked = createApp(await lockedDeps(), ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
    const closed = await checkoutAt(
      locked,
      globex.host,
      globex.slug,
      globex.id,
      setup.scope.vendorId,
      globex.storePlanId,
    );
    expect([closed.status, ((await closed.json()) as { code: string }).code]).toEqual([
      409,
      "reseller_checkout_closed",
    ]);
    await harness.db.update(resellers).set({ status: "suspended" }).where(eq(resellers.id, globex.id));
    const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
    const suspended = await checkoutAt(
      app,
      globex.host,
      globex.slug,
      globex.id,
      setup.scope.vendorId,
      globex.storePlanId,
    );
    expect([suspended.status, ((await suspended.json()) as { code: string }).code]).toEqual([
      409,
      "reseller_checkout_closed",
    ]);
    expect(stripe.checkoutSessions).toHaveLength(0);
  });
});

describe("a reseller never sees nor touches the brand, domains, Stripe or customers of others", () => {
  test("the vendor and another reseller are out of reach of the reseller, and the reseller is out of theirs", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const listed = await ok<{ data: { id: string }[] }>(globex.admin, "GET", "/v1/brands");
    expect(listed.data.map((brand) => brand.id)).toEqual([globex.brandId]);
    const vendorBrands = await ok<{ data: { id: string }[] }>(setup.owner, "GET", "/v1/brands");
    expect(vendorBrands.data.map((brand) => brand.id)).toEqual([setup.brandId]);
    const connections = await ok<{ data: { id: string }[] }>(initech.admin, "GET", "/v1/stripe/connections");
    const globexConnections = await ok<{ data: { id: string }[] }>(globex.admin, "GET", "/v1/stripe/connections");
    expect(connections.data).toHaveLength(1);
    expect(globexConnections.data.map((row) => row.id)).not.toContain(connections.data[0]?.id);
    const foreign: [TestPrincipal, string, string, unknown?][] = [
      [globex.admin, "GET", `/v1/brands/${setup.brandId}`],
      [globex.admin, "PATCH", `/v1/brands/${setup.brandId}`, { name: "Taken" }],
      [globex.admin, "GET", `/v1/brands/${initech.brandId}`],
      [globex.admin, "GET", `/v1/brands/${setup.brandId}/domains`],
      [globex.admin, "DELETE", `/v1/stripe/connections/${connections.data[0]?.id}`],
      [globex.admin, "GET", `/v1/licenses/${initech.licenseId}`],
      [globex.admin, "GET", `/v1/store-plans/${initech.storePlanId}`],
      [setup.owner, "PATCH", `/v1/brands/${globex.brandId}`, { name: "Taken" }],
      [setup.owner, "GET", `/v1/store-plans/${globex.storePlanId}`],
    ];
    for (const [principal, method, path, body] of foreign) {
      const response = await harness.request(principal, method, path, body);
      expect([method, path, response.status]).toEqual([method, path, 404]);
    }
    const otherProduct = await harness.request(globex.admin, "GET", `/v1/products/${setup.scope.productId}/hosts`);
    expect(otherProduct.status).toBe(200);
    expect(((otherProduct.json as { data: { host: string }[] }).data ?? []).map((row) => row.host)).toEqual([
      globex.host,
    ]);
    const vendorAssignments = await harness.request(
      globex.admin,
      "PUT",
      `/v1/stripe/assignments/${setup.scope.productId}`,
      { connectionId: globexConnections.data[0]?.id },
    );
    expect(vendorAssignments.status).toBe(403);
  });

  test("a reseller lists and edits only its own prices and presets, and has no add-ons nor support levels", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const productId = setup.scope.productId;
    const own = await ok<{ data: { planId: string }[] }>(globex.admin, "GET", `/v1/prices?productId=${productId}`);
    expect(own.data.map((price) => price.planId)).toEqual([globex.planId]);
    const presets = await ok<{ data: { planId: string }[] }>(
      globex.admin,
      "GET",
      `/v1/store-plans?productId=${productId}`,
    );
    expect(presets.data.map((preset) => preset.planId)).toEqual([globex.planId]);
    const vendorPrices = await ok<{ data: { planId: string }[] }>(
      setup.owner,
      "GET",
      `/v1/prices?productId=${productId}`,
    );
    expect(vendorPrices.data.map((price) => price.planId)).not.toContain(globex.planId);
    const closed: [string, string, unknown?][] = [
      ["POST", "/v1/prices", { productId, kind: "plan", planId: initech.planId, monthlyAmount: 100 }],
      ["POST", "/v1/prices", { productId, kind: "plan", planId: setup.plan.id, monthlyAmount: 100 }],
      ["POST", "/v1/store-plans", { productId, planId: initech.planId, nameLabels: { en: "Taken" } }],
      ["GET", `/v1/plans/${initech.planId}/store-terms`],
      ["PUT", `/v1/plans/${initech.planId}/store-terms`, { allowsOffline: true }],
      ["GET", `/v1/addons?productId=${productId}`],
      ["GET", `/v1/support-levels?productId=${productId}`],
    ];
    for (const [method, path, body] of closed) {
      const response = await harness.request(globex.admin, method, path, body);
      expect([method, path, response.status >= 400]).toEqual([method, path, true]);
    }
  });

  test("without resellers.issuers the reseller keeps reading its brand and cannot change it", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, await lockedDeps());
    expect((await locked.request(globex.admin, "GET", `/v1/brands/${globex.brandId}`)).status).toBe(200);
    const changed = await locked.request(globex.admin, "PATCH", `/v1/brands/${globex.brandId}`, { name: "Renamed" });
    expect(changed.json).toMatchObject({ code: "feature_not_licensed", capability: "resellers.issuers" });
    const vendorChange = await locked.request(setup.owner, "PATCH", `/v1/brands/${setup.brandId}`, { name: "Kept" });
    expect(vendorChange.status).toBe(200);
  });
});
