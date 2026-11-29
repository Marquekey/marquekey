import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { artifactDownloads } from "@marquekey/db/artifacts";
import { contacts, customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { instanceLicense } from "@marquekey/db/instance";
import { licenses } from "@marquekey/db/licenses";
import { productModes } from "@marquekey/db/products";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeEvents } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeArtifact, makeArtifactFile } from "@marquekey/db/testing/artifacts.factory";
import { makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeContact } from "@marquekey/db/testing/customers.factory";
import {
  makeStoreCustomer,
  makeStoreSession,
  makeStoreSocialProvider,
} from "@marquekey/db/testing/store-users.factory";
import { hashSecret } from "@marquekey/platform/secrets";
import { and, eq } from "drizzle-orm";
import { DEFAULT_COLORS } from "../../brand/brand.palette.ts";
import { sendQueuedEmails } from "../../emails/emails.send.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { STORE_MODE_HEADER } from "../../infra/host-routing.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import type { FakeMail } from "../../infra/testing/mail.fake.ts";
import {
  BUYER_TOKEN,
  type Partner,
  reachVendorSmtp,
  resellerShops,
  resellerStripeKey,
  type Vendor,
} from "../../infra/testing/reseller-shops.ts";
import { FakeStripe, fakeAccountIdOf } from "../../infra/testing/stripe.fake.ts";
import { useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { sessionCookieName, storeSessionCookie } from "../../store-accounts/store-accounts.session.ts";
import { deliver, orderRow, StripeWorld } from "../../stripe-events/testing/stripe-events.fixtures.ts";

const SHARED_BUYER = "ada@contoso.test";
const SHARED_TOKEN = "sharedbuyersession";
const SESSION_ENDS_AT = new Date("2027-01-01T00:00:00Z");
const PUBLISHED_AT = new Date("2026-01-01T00:00:00Z");
const UNKNOWN_LICENSE = "lic_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const UNKNOWN_ACTIVATION = "act_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const UNKNOWN_ORDER = "ord_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const UNKNOWN_CODE = "ZZZZ-ZZZZ";
const VENDOR_KEY = `rk_test_Vendor0001${"x".repeat(24)}`;
const LICENSE_PATH = "/v1/portal/licenses/{id}";

const LICENSE_ROUTES: readonly (readonly [string, string, unknown?])[] = [
  ["GET", ""],
  ["GET", "/change-options"],
  ["GET", "/activations"],
  ["GET", "/downloads"],
  ["GET", "/usage"],
  ["POST", "/offline", { request: "MKQ1:unread" }],
  ["POST", "/offline/batches", { file: "unread" }],
  ["POST", "/rotate-key"],
  ["POST", "/renew"],
  ["POST", "/send-key"],
  ["POST", "/billing-portal"],
  ["POST", "/subscription/preview", { instances: 2 }],
  ["POST", "/subscription/change", { instances: 2 }],
  ["POST", "/support", { supportLevel: "priority" }],
  ["POST", "/extension", { instances: 2 }],
  ["POST", "/activation-links"],
];

const harness = useHarness("resellers_hosts");
const { ok, vendor, partner, connectWith } = resellerShops(harness);
const mail = () => harness.deps.mail as FakeMail;
let stripe: FakeStripe;
let issuers: MarquekeyIssuer[] = [];

beforeAll(() => {
  reachVendorSmtp(harness);
});

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
});

interface Answer {
  status: number;
  text: string;
  json: unknown;
}

type Caller = (host: string, method: string, path: string, body?: unknown) => Promise<Answer>;

function callerWith(vendorId: string, token: string, request = harness.request): Caller {
  const cookie = storeSessionCookie(harness.deps, { vendorId, mode: "test" }, token);
  return (host, method, path, body) =>
    request(null, method, `http://${host}${path}`, body, {
      headers: {
        origin: `http://${host}`,
        [STORE_MODE_HEADER]: "test",
        cookie: `${sessionCookieName("test")}=${cookie}`,
      },
    });
}

function outcome(answer: Answer) {
  const { code, detail, title } = answer.json as Record<string, unknown>;
  return { status: answer.status, code, detail, title };
}

async function vendorSale(setup: Vendor) {
  const customer = await ok<{ id: string }>(setup.owner, "POST", "/v1/customers", {
    name: "Contoso Direct",
    contacts: [{ email: SHARED_BUYER, name: "Ada" }],
  });
  await harness.db.update(contacts).set({ portalRole: "manager" }).where(eq(contacts.customerId, customer.id));
  const sold = await ok<{ license: { id: string } }>(setup.owner, "POST", "/v1/licenses", {
    planId: setup.plan.id,
    customerId: customer.id,
    term: "perpetual",
  });
  return sold.license.id;
}

async function sharedBuyer(setup: Vendor, partners: readonly Partner[]): Promise<Caller> {
  const storeCustomer = await makeStoreCustomer(setup.ctx, { email: SHARED_BUYER });
  await makeStoreSession(setup.ctx, {
    storeCustomer,
    tokenHash: hashSecret(`${SHARED_TOKEN}${setup.scope.vendorId}`),
    expiresAt: SESSION_ENDS_AT,
  });
  for (const shop of partners) {
    const [customer] = await harness.db.select().from(customers).where(eq(customers.id, shop.customerId));
    if (!customer) {
      throw new Error("the partner has no customer");
    }
    await makeContact(shop.ctx, { customer, email: SHARED_BUYER, portalRole: "manager" });
  }
  return callerWith(setup.scope.vendorId, `${SHARED_TOKEN}${setup.scope.vendorId}`);
}

async function activationOf(shop: Partner) {
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, shop.licenseId));
  if (!license) {
    throw new Error("the partner has no license");
  }
  return makeActivation(shop.ctx, { license });
}

async function placeOrder(call: Caller, shop: Partner) {
  const response = await call(shop.host, "POST", `/v1/store/${shop.slug}/checkout`, {
    storePlanId: shop.storePlanId,
    interval: "P1M",
    instances: 1,
    customerId: shop.customerId,
  });
  expect([response.status, response.status === 200 ? "" : response.text]).toEqual([200, ""]);
  return orderRow(harness, (response.json as { orderId: string }).orderId);
}

async function deliveredMail() {
  mail().sent.length = 0;
  await harness.db
    .update(emailOutbox)
    .set({ status: "pending", nextAttemptAt: harness.clock.now() })
    .where(eq(emailOutbox.status, "suppressed_test"));
  while ((await sendQueuedEmails(harness.deps)) > 0) {}
  return mail().sent.map(({ mail: sent }) => sent);
}

async function lockedDeps(): Promise<Deps> {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  return { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
}

describe("a license of a reseller is served only from the hosts of its reseller", () => {
  test("the routes of a license cover the whole portal", () => {
    const paths = Object.keys(
      harness.app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "portal", version: "1" } }).paths ?? {},
    );
    const license = paths
      .filter((path) => path.startsWith(`${LICENSE_PATH}`))
      .map((path) => path.slice(LICENSE_PATH.length));
    expect([...new Set(LICENSE_ROUTES.map(([, path]) => path))].sort()).toEqual(license.sort());
  });

  test("one buyer of the vendor and of two resellers sees on each host only the licenses of that host", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const direct = await vendorSale(setup);
    const call = await sharedBuyer(setup, [globex, initech]);
    const listed = async (host: string) => {
      const answer = await call(host, "GET", "/v1/portal/licenses");
      expect(answer.status).toBe(200);
      return (answer.json as { data: { id: string }[] }).data.map((row) => row.id);
    };
    expect(await listed(globex.host)).toEqual([globex.licenseId]);
    expect(await listed(initech.host)).toEqual([initech.licenseId]);
    expect(await listed(setup.storeHost)).toEqual([direct]);
  });

  test("every portal route of a license answers on a foreign host as for an id that never existed", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const direct = await vendorSale(setup);
    const call = await sharedBuyer(setup, [globex, initech]);
    const crossed = [
      { host: setup.storeHost, licenseId: globex.licenseId },
      { host: initech.host, licenseId: globex.licenseId },
      { host: globex.host, licenseId: direct },
    ];
    for (const { host, licenseId } of crossed) {
      for (const [method, path, body] of LICENSE_ROUTES) {
        const foreign = await call(host, method, `/v1/portal/licenses/${licenseId}${path}`, body);
        const unknown = await call(host, method, `/v1/portal/licenses/${UNKNOWN_LICENSE}${path}`, body);
        expect([method, path, outcome(foreign)]).toEqual([method, path, outcome(unknown)]);
        expect([method, path, foreign.status]).toEqual([method, path, 404]);
      }
    }
    const own = await call(globex.host, "GET", `/v1/portal/licenses/${globex.licenseId}`);
    expect(own.status).toBe(200);
  });

  test("the activations, activation codes and orders of a reseller stay on its hosts", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const call = await sharedBuyer(setup, [globex, initech]);
    const activation = await activationOf(globex);
    const order = await placeOrder(call, globex);
    const created = await call(globex.host, "POST", `/v1/portal/licenses/${globex.licenseId}/activation-links`);
    expect(created.status).toBe(201);
    const { code } = created.json as { code: string };
    const reads: readonly (readonly [string, string, string])[] = [
      ["POST", `/v1/portal/activations/${activation.id}/bundle`, `/v1/portal/activations/${UNKNOWN_ACTIVATION}/bundle`],
      [
        "POST",
        `/v1/portal/activations/${activation.id}/deactivate`,
        `/v1/portal/activations/${UNKNOWN_ACTIVATION}/deactivate`,
      ],
      ["GET", `/v1/portal/activation-links/${code}`, `/v1/portal/activation-links/${UNKNOWN_CODE}`],
      ["GET", `/v1/store/orders/${order.id}`, `/v1/store/orders/${UNKNOWN_ORDER}`],
    ];
    for (const host of [setup.storeHost, initech.host]) {
      for (const [method, foreign, unknown] of reads) {
        expect([host, foreign, outcome(await call(host, method, foreign))]).toEqual([
          host,
          foreign,
          outcome(await call(host, method, unknown)),
        ]);
      }
    }
    expect((await call(globex.host, "GET", `/v1/store/orders/${order.id}`)).status).toBe(200);
    expect((await call(globex.host, "GET", `/v1/portal/activation-links/${code}`)).status).toBe(200);
  });
});

describe("a store on the hosts of a reseller", () => {
  test("a purchase charges the Stripe of the reseller and the emails carry only its brand and host", async () => {
    const setup = await vendor();
    await ok(setup.owner, "POST", "/v1/stripe/connections", { secretKey: VENDOR_KEY });
    const [assigned] = await harness.db
      .select({ connectionId: productModes.stripeConnectionId })
      .from(productModes)
      .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
    const globex = await partner(setup);
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`);
    const order = await placeOrder(call, globex);
    expect(order).toMatchObject({ resellerId: globex.id, stripeConnectionId: globex.connectionId, status: "pending" });
    const [session] = stripe.checkoutSessions;
    expect(session?.account).toBe(fakeAccountIdOf(resellerStripeKey("Globex")));
    expect(String(session?.params.success_url)).toStartWith(`http://${globex.host}/`);
    expect(String(session?.params.cancel_url)).toStartWith(`http://${globex.host}/`);
    const world = new StripeWorld(stripe, "resellerhosts");
    const paid = await world.paySubscription(harness, order, harness.clock.now());
    const answer = await deliver(harness, stripe, globex.connectionId, {
      id: "evt_resellerhosts_paid",
      type: "checkout.session.completed",
      object: paid.sessionId,
    });
    expect(answer.status).toBe(200);
    const fulfilled = await orderRow(harness, order.id);
    expect(fulfilled.status).toBe("paid");
    const [license] = await harness.db
      .select()
      .from(licenses)
      .where(eq(licenses.id, fulfilled.licenseId ?? ""));
    expect(license).toMatchObject({ resellerId: globex.id, customerId: globex.customerId });
    const [subscription] = await harness.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.licenseId, fulfilled.licenseId ?? ""));
    expect(subscription?.stripeConnectionId).toBe(globex.connectionId);
    const [modes] = await harness.db
      .select({ connectionId: productModes.stripeConnectionId })
      .from(productModes)
      .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
    expect(modes?.connectionId).toBe(assigned?.connectionId ?? "");
    const listed = await call(globex.host, "GET", "/v1/portal/licenses");
    expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).toContain(fulfilled.licenseId ?? "");
    const delivered = await deliveredMail();
    expect(delivered.length).toBeGreaterThan(0);
    for (const sent of delivered) {
      expect(sent.from.address).toBe("care@globex.test");
      expect(`${sent.subject}\n${sent.text}\n${sent.html}`).not.toMatch(/northwind|marquekey/i);
    }
    expect(delivered.some((sent) => sent.text.includes(`http://${globex.host}`))).toBe(true);
  });

  test("the same Stripe account on the vendor and two resellers: each webhook drops the orders of the others", async () => {
    const setup = await vendor();
    const shared = resellerStripeKey("Shared");
    const globex = await partner(setup, "Globex", connectWith(shared));
    const initech = await partner(setup, "Initech", connectWith(shared));
    const vendorSide = await ok<{ connection: { id: string } }>(setup.owner, "POST", "/v1/stripe/connections", {
      secretKey: shared,
    });
    const order = await placeOrder(callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`), globex);
    const world = new StripeWorld(stripe, "resellershared");
    const paid = await world.paySubscription(harness, order, harness.clock.now());
    const event = { id: "evt_resellershared", type: "checkout.session.completed", object: paid.sessionId };
    for (const connectionId of [initech.connectionId, vendorSide.connection.id]) {
      expect((await deliver(harness, stripe, connectionId, event)).status).toBe(200);
      const [seen] = await harness.db
        .select({ result: stripeEvents.result })
        .from(stripeEvents)
        .where(and(eq(stripeEvents.stripeConnectionId, connectionId), eq(stripeEvents.eventId, event.id)));
      expect(seen?.result).toBe("ignored");
      expect((await orderRow(harness, order.id)).status).toBe("pending");
    }
    expect((await deliver(harness, stripe, globex.connectionId, event)).status).toBe(200);
    const fulfilled = await orderRow(harness, order.id);
    expect(fulfilled.status).toBe("paid");
    const invoice = { id: "evt_resellershared_invoice", type: "invoice.paid", object: paid.first.invoiceId };
    const before = await harness.db.select().from(subscriptions).where(eq(subscriptions.resellerId, globex.id));
    expect((await deliver(harness, stripe, initech.connectionId, invoice)).status).toBe(200);
    const [seen] = await harness.db
      .select({ result: stripeEvents.result })
      .from(stripeEvents)
      .where(and(eq(stripeEvents.stripeConnectionId, initech.connectionId), eq(stripeEvents.eventId, invoice.id)));
    expect(seen?.result).toBe("ignored");
    expect(await harness.db.select().from(subscriptions).where(eq(subscriptions.resellerId, globex.id))).toEqual(
      before,
    );
  });

  test("its own domains serve its brand, its plans and its links, and an unverified one serves nothing", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const brand = { id: globex.brandId, vendorId: setup.scope.vendorId, name: "Globex", colors: DEFAULT_COLORS };
    const domains = { status: "verified", verifiedAt: harness.clock.now() } as const;
    await makeBrandDomain(globex.ctx, { brand, ...domains, host: "store.globex.test" });
    await makeBrandDomain(globex.ctx, { brand, ...domains, host: "portal.globex.test", purpose: "portal" });
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`);
    for (const host of ["store.globex.test", "portal.globex.test"]) {
      const shown = await call(host, "GET", "/v1/public/brand");
      expect(shown.json).toMatchObject({ name: "Globex", legalName: "Globex Partners Ltd", poweredBy: null });
    }
    const catalog = await call("store.globex.test", "GET", `/v1/store/${globex.slug}/catalog`);
    expect((catalog.json as { plans: { id: string }[] }).plans.map((plan) => plan.id)).toEqual([globex.storePlanId]);
    const links = await call("store.globex.test", "GET", `/v1/public/links?product=${globex.slug}`);
    const urls = links.json as { storeUrl: string; portalUrl: string };
    expect(new URL(urls.storeUrl).host).toBe("store.globex.test");
    expect(new URL(urls.portalUrl).host).toBe("portal.globex.test");
    const portal = await call("portal.globex.test", "GET", "/v1/portal/licenses");
    expect((portal.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([globex.licenseId]);
    await call("portal.globex.test", "POST", `/v1/portal/licenses/${globex.licenseId}/send-key`);
    const keyMails = await deliveredMail();
    expect(keyMails.some((sent) => sent.text.includes("http://portal.globex.test/"))).toBe(true);
    expect(keyMails.filter((sent) => /northwind/i.test(sent.text))).toEqual([]);
    const live = await harness.request(
      null,
      "GET",
      `http://store.globex.test/v1/store/${globex.slug}/catalog`,
      undefined,
      {
        headers: { [STORE_MODE_HEADER]: "live" },
      },
    );
    expect(live.status).toBe(404);
    const initech = await partner(setup, "Initech");
    const pending = { id: initech.brandId, vendorId: setup.scope.vendorId, name: "Initech", colors: DEFAULT_COLORS };
    await makeBrandDomain(initech.ctx, { brand: pending, host: "store.initech.test" });
    const unverified = await call("store.initech.test", "GET", "/v1/public/brand");
    expect(unverified.json).toMatchObject({ code: "domain_not_verified" });
  });

  test("it offers neither the sign-in, nor the trials, nor the feature prices that belong to the vendor", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    await makeStoreSocialProvider(setup.ctx, { enabled: true });
    await harness.db
      .update(storeSettings)
      .set({ trialsEnabled: true })
      .where(eq(storeSettings.productId, setup.scope.productId));
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`);
    const options = (host: string) => call(host, "GET", "/v1/store/auth/options");
    expect((await options(setup.storeHost)).json).toEqual({ socialProviders: ["google"] });
    expect((await options(globex.host)).json).toEqual({ socialProviders: [] });
    expect((await call(globex.host, "GET", "/v1/store/auth/sign-in/google")).status).toBe(404);
    const catalogOf = async (host: string) =>
      (await call(host, "GET", `/v1/store/${globex.slug}/catalog`)).json as { trialsEnabled: boolean };
    expect((await catalogOf(setup.storeHost)).trialsEnabled).toBe(true);
    expect((await catalogOf(globex.host)).trialsEnabled).toBe(false);
    const links = await call(globex.host, "GET", `/v1/public/links?product=${globex.slug}`);
    expect(links.json).toMatchObject({ trialUrl: null, trialDays: null, upgradeUrls: {} });
  });
});

describe("the portal hands a customer of a reseller the variant of its reseller", () => {
  async function published(setup: Vendor, access: Record<string, unknown> = {}) {
    await harness.db
      .update(storeSettings)
      .set({ portalDownloadsEnabled: true })
      .where(eq(storeSettings.productId, setup.scope.productId));
    return makeArtifact(setup.ctx, {
      status: "published",
      publishedAt: PUBLISHED_AT,
      access: { states: ["valid", "grace"], plans: [], features: [], public: false, includeTrials: true, ...access },
    });
  }

  async function filesOf(setup: Vendor, globex: Partner, initech: Partner, access?: Record<string, unknown>) {
    const artifact = await published(setup, access);
    const vendorFile = await makeArtifactFile(setup.ctx, { artifact });
    const vendorArm = await makeArtifactFile(setup.ctx, { artifact, platform: "linux-arm64" });
    const own = await makeArtifactFile(setup.ctx, { artifact, resellerId: globex.id });
    const other = await makeArtifactFile(setup.ctx, { artifact, resellerId: initech.id });
    return { vendorFile, vendorArm, own, other };
  }

  test("the list and the download give its variant, fall back to the vendor by platform and refuse the rest", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const { vendorFile, vendorArm, own, other } = await filesOf(setup, globex, initech);
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`);
    const listed = await call(globex.host, "GET", `/v1/portal/licenses/${globex.licenseId}/downloads`);
    expect([listed.status, listed.status === 200 ? "" : listed.text]).toEqual([200, ""]);
    const [release] = (listed.json as { data: { files: { id: string }[] }[] }).data;
    expect((release?.files ?? []).map((file) => file.id).sort()).toEqual([own.id, vendorArm.id].sort());
    const download = (fileId: string) =>
      call(globex.host, "POST", `/v1/portal/artifact-files/${fileId}/download`, { licenseId: globex.licenseId });
    expect((await download(own.id)).status).toBe(200);
    expect((await download(vendorArm.id)).status).toBe(200);
    expect((await download(vendorFile.id)).status).toBe(404);
    expect((await download(other.id)).status).toBe(404);
    const logged = await harness.db
      .select()
      .from(artifactDownloads)
      .where(eq(artifactDownloads.licenseId, globex.licenseId));
    expect(logged.map((row) => row.artifactFileId).sort()).toEqual([own.id, vendorArm.id].sort());
  });

  test("the license of another reseller on the same file gets its own variant only", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const { own, other } = await filesOf(setup, globex, initech);
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${initech.id}`);
    const download = (fileId: string) =>
      call(initech.host, "POST", `/v1/portal/artifact-files/${fileId}/download`, { licenseId: initech.licenseId });
    expect((await download(other.id)).status).toBe(200);
    expect((await download(own.id)).status).toBe(404);
  });

  test("without resellers.issuers the customer gets the variant of the vendor on public channels", async () => {
    const setup = await vendor();
    const globex = await partner(setup);
    const initech = await partner(setup, "Initech");
    const { vendorFile, vendorArm, own } = await filesOf(setup, globex, initech, { public: true });
    const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, await lockedDeps());
    const call = callerWith(setup.scope.vendorId, `${BUYER_TOKEN}${globex.id}`, locked.request);
    const listed = await call(globex.host, "GET", `/v1/portal/licenses/${globex.licenseId}/downloads`);
    const [release] = (listed.json as { data: { files: { id: string }[] }[] }).data;
    expect((release?.files ?? []).map((file) => file.id).sort()).toEqual([vendorFile.id, vendorArm.id].sort());
    const refused = await call(globex.host, "POST", `/v1/portal/artifact-files/${own.id}/download`, {
      licenseId: globex.licenseId,
    });
    expect(refused.status).toBe(404);
  });
});
