import { beforeAll, beforeEach, expect, test } from "bun:test";
import { brandDomains } from "@marquekey/db/brands";
import { platformStripeEvents } from "@marquekey/db/cloud-billing";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { emailOutbox } from "@marquekey/db/emails";
import { licenses } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeEvents } from "@marquekey/db/stripe";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { type BillingLab, openBillingLab, WEBHOOK_SECRET } from "../cloud-billing/test/cloud-billing.lab.ts";
import { signWebhookPayload } from "../infra/stripe.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { setConnectPlatform } from "../stripe-connections/stripe-connections.connect.ts";
import { runDueSyncs } from "../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  eventBody,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  type ShopOptions,
  type StripeEventInput,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("store_cloud");
const random = seededRandom("store-cloud");
const HOST_DOMAIN = "vendors.test";
const CONNECT_WEBHOOK = "/v1/stripe/connect-webhook/test";
const stripe = new FakeStripe();
let lab: BillingLab;
let accounts = 0;
let worlds = 0;

beforeAll(async () => {
  harness.deps.stripe = stripe;
  lab = await openBillingLab(harness);
  await lab.insertKey();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.vendorHostDomain", value: HOST_DOMAIN, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: HOST_DOMAIN } });
  await setConnectPlatform(
    harness.deps,
    "test",
    JSON.stringify({ clientId: "ca_CloudClient0001", secretKey: `sk_test_Cloud${"c".repeat(20)}` }),
  );
});

beforeEach(() => {
  harness.deps.stripe = stripe;
});

async function setProfile(value: "selfhosted" | "cloud") {
  await harness.db.update(instanceSettings).set({ value }).where(eq(instanceSettings.key, "instance.profile"));
  await harness.db
    .update(instanceSettings)
    .set({ value: value === "cloud" })
    .where(eq(instanceSettings.key, "cloud.plans.enforced"));
}

async function shopInCloud(options?: ShopOptions) {
  await setProfile("selfhosted");
  const shop = await openShop(harness, random, options);
  await setProfile("cloud");
  return shop;
}

function connectSecret(): string {
  const endpoint = [...stripe.endpoints.values()].find((item) => item.isConnect);
  if (!endpoint) {
    throw new Error("no Connect endpoint");
  }
  return endpoint.secret;
}

async function connectShop() {
  accounts += 1;
  const accountId = `acct_cloud${String(accounts).padStart(6, "0")}`;
  const shop = await shopInCloud({
    connect: async (owner) => {
      const start = await harness.request(owner, "GET", "/v1/stripe/connect/start");
      const state = new URL((start.json as { url: string }).url).searchParams.get("state") ?? "";
      const code = `ac_cloud${accounts}`;
      stripe.oauthCodes.set(code, { accountId, livemode: false });
      const callback = await harness.request(
        owner,
        "GET",
        `/v1/stripe/connect/callback?code=${code}&state=${encodeURIComponent(state)}`,
      );
      return new URL(callback.headers.get("location") ?? "").searchParams.get("connected") ?? "";
    },
  });
  return { shop, accountId };
}

async function paidSession(shop: Shop) {
  const buyer = await newBuyer(harness, shop, random);
  const order = await placeOrder(harness, shop, buyer, { storePlanId: shop.preset, interval: "P1M", instances: 1 });
  const world = new StripeWorld(stripe, `sc${worlds++}x`);
  const paid = await world.paySubscription(harness, order, harness.clock.now());
  return { buyer, order, world, paid };
}

function postSigned(path: string, body: unknown, secret: string) {
  const signature = signWebhookPayload(secret, JSON.stringify(body), harness.clock.now());
  return harness.request(null, "POST", path, body, { headers: { "stripe-signature": signature } });
}

function sendConnect(input: StripeEventInput, secret = connectSecret()) {
  return postSigned(CONNECT_WEBHOOK, eventBody(input, harness.clock.now()), secret);
}

function platformPayload(type: string, object: unknown, account?: string) {
  const signed = lab.fake.signedEvent(type, object as never, WEBHOOK_SECRET);
  const event = { ...JSON.parse(signed.payload), ...(account ? { account } : {}) };
  return JSON.stringify(event);
}

function sendPlatform(payload: string, secret: string) {
  return lab.post({ payload, header: signWebhookPayload(secret, payload, harness.clock.now()) });
}

async function platformReceipts() {
  return (await harness.db.select().from(platformStripeEvents)).length;
}

async function connectReceipts(connectionId: string) {
  return harness.db.select().from(stripeEvents).where(eq(stripeEvents.stripeConnectionId, connectionId));
}

async function paidPlatformCheckout() {
  const owner = await lab.vendorOn();
  const sessionId = await lab.checkout(owner, "starter");
  lab.fake.payCheckout(sessionId);
  return { owner, object: lab.fake.objectOf(sessionId) };
}

async function planIdOf(vendorId: string) {
  return (await lab.planOf(vendorId))?.planId;
}

test("a Connect event sent to the platform webhook changes nothing, whichever secret signs it", async () => {
  const { owner, object } = await paidPlatformCheckout();
  const devPlan = await planIdOf(owner.vendorId);
  const before = await platformReceipts();
  const connectEvent = platformPayload("checkout.session.completed", object, "acct_vendor000001");
  const signedByConnect = await sendPlatform(connectEvent, connectSecret());
  expect([signedByConnect.status, signedByConnect.json?.code]).toEqual([400, "invalid_webhook_signature"]);
  const signedByPlatform = await sendPlatform(connectEvent, WEBHOOK_SECRET);
  expect(signedByPlatform.status).toBe(200);
  expect(await platformReceipts()).toBe(before);
  expect(await planIdOf(owner.vendorId)).toBe(devPlan);

  const own = await sendPlatform(platformPayload("checkout.session.completed", object), WEBHOOK_SECRET);
  expect(own.status).toBe(200);
  expect(await platformReceipts()).toBe(before + 1);
  expect(await planIdOf(owner.vendorId)).toBe(await lab.planId("starter"));
});

test("a sale of a connected account delivered to the platform webhook never fulfills the order", async () => {
  const { shop, accountId } = await connectShop();
  const { order, paid, world } = await paidSession(shop);
  const before = await platformReceipts();
  const event = eventBody(
    { id: world.id("evt"), type: "checkout.session.completed", object: paid.sessionId, account: accountId },
    harness.clock.now(),
  );
  const answer = await sendPlatform(JSON.stringify(event), WEBHOOK_SECRET);
  expect(answer.status).toBe(200);
  expect(await platformReceipts()).toBe(before);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  expect(await connectReceipts(shop.connectionId)).toEqual([]);
});

test("a platform event sent to the Connect webhook changes nothing, whichever secret signs it", async () => {
  const { shop, accountId } = await connectShop();
  const { order, paid, world } = await paidSession(shop);
  const platformEvent = { id: world.id("evt"), type: "checkout.session.completed", object: paid.sessionId };
  const signedByPlatform = await sendConnect(platformEvent, WEBHOOK_SECRET);
  expect([signedByPlatform.status, (signedByPlatform.json as { code?: string }).code]).toEqual([
    400,
    "invalid_webhook_signature",
  ]);
  const withoutAccount = await sendConnect(platformEvent);
  expect([withoutAccount.status, withoutAccount.json]).toEqual([200, { received: true }]);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  expect(await connectReceipts(shop.connectionId)).toEqual([]);

  const own = await sendConnect({ ...platformEvent, id: world.id("evt"), account: accountId });
  expect(own.status).toBe(200);
  expect((await orderRow(harness, order.id)).status).toBe("paid");
  expect(await connectReceipts(shop.connectionId)).toHaveLength(1);
});

test("a Connect event never reaches the webhook of a restricted key connection", async () => {
  const shop = await shopInCloud();
  const { order, paid, world } = await paidSession(shop);
  const event = { id: world.id("evt"), type: "checkout.session.completed", object: paid.sessionId };
  const answer = await deliver(harness, stripe, shop.connectionId, { ...event, account: "acct_vendor000001" });
  expect(answer.status).toBe(200);
  expect((await orderRow(harness, order.id)).status).toBe("pending");
  expect(await connectReceipts(shop.connectionId)).toEqual([]);
});

async function vendorHostOf(vendorId: string) {
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return `${vendor?.slug}.${HOST_DOMAIN}`;
}

async function magicTokenOf(vendorId: string) {
  const [row] = await harness.db.delete(emailOutbox).where(eq(emailOutbox.vendorId, vendorId)).returning();
  if (!row) {
    throw new Error("no magic link email");
  }
  const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
  return /\/store\/sign-in#token=(mk_ml_[A-Za-z0-9_-]+)/.exec(JSON.parse(payload).text)?.[1] ?? "";
}

function visit(host: string, cookie?: string) {
  const origin = `http://${host}`;
  return (method: string, path: string, body?: unknown) =>
    harness.request(null, method, `${origin}${path}`, body, {
      headers: { origin, "x-store-mode": "test", ...(cookie === undefined ? {} : { cookie }) },
    });
}

interface StoredCookie {
  pair: string;
  host: string;
  domain: string | null;
  path: string;
}

function stored(setCookie: string, host: string): StoredCookie {
  const [pair = "", ...attributes] = setCookie.split(";").map((part) => part.trim());
  const attribute = (name: string) =>
    attributes.find((part) => part.toLowerCase().startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
  return { pair, host, domain: attribute("domain")?.replace(/^\./, "") ?? null, path: attribute("path") ?? "/" };
}

function browserSends(cookie: StoredCookie, host: string, path: string) {
  const isHostMatch =
    cookie.domain === null ? cookie.host === host : host === cookie.domain || host.endsWith(`.${cookie.domain}`);
  const isPathMatch = path === cookie.path || cookie.path === "/" || path.startsWith(`${cookie.path}/`);
  return isHostMatch && isPathMatch;
}

test("the session of a customer stays on the host of its vendor and is worthless on the host of another", async () => {
  const [a, b] = [await shopInCloud(), await shopInCloud()];
  const [hostA, hostB] = [await vendorHostOf(a.vendorId), await vendorHostOf(b.vendorId)];
  const email = "buyer@vendor-a.test";
  expect((await visit(hostA)("POST", "/v1/store/auth/magic-link", { email })).status).toBe(200);
  const verified = await visit(hostA)("POST", "/v1/store/auth/magic-link/verify", {
    token: await magicTokenOf(a.vendorId),
  });
  expect(verified.status).toBe(200);
  const cookies = verified.headers.getSetCookie().map((line) => stored(line, hostA));
  expect(cookies.length).toBeGreaterThan(0);
  expect(cookies.map((cookie) => cookie.domain)).toEqual(cookies.map(() => null));
  const session = cookies.find((cookie) => cookie.pair.startsWith("mk_store_test="));
  if (!session) {
    throw new Error("no session cookie");
  }
  expect(browserSends(session, hostA, "/v1/store/me")).toBe(true);
  for (const host of [hostB, HOST_DOMAIN, `other.${hostA}`]) {
    expect([host, browserSends(session, host, "/v1/store/me")]).toEqual([host, false]);
  }
  expect((await visit(hostA, session.pair)("GET", "/v1/store/me")).status).toBe(200);
  expect((await visit(hostB, session.pair)("GET", "/v1/store/me")).status).toBe(401);
  expect((await visit(hostB)("GET", "/v1/store/me")).status).toBe(401);
});

async function suspend(vendorId: string, reason: "abuse" | "legal") {
  const isLegal = reason === "legal";
  await harness.db.update(vendors).set({ status: "suspended" }).where(eq(vendors.id, vendorId));
  await harness.db.insert(vendorSuspensions).values({
    vendorId,
    reason,
    note: isLegal ? "Court order 42" : null,
    blockInstances: isLegal,
  });
}

async function licenseRow(id: string) {
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, id));
  if (!row) {
    throw new Error("no license");
  }
  return row;
}

async function subscribedShop() {
  const { shop, accountId } = await connectShop();
  const sale = await paidSession(shop);
  const fulfilled = await sendConnect({
    id: sale.world.id("evt"),
    type: "checkout.session.completed",
    object: sale.paid.sessionId,
    account: accountId,
  });
  expect(fulfilled.status).toBe(200);
  await runDueSyncs(harness.deps);
  const licenseId = (await orderRow(harness, sale.order.id)).licenseId as string;
  return { shop, accountId, ...sale, licenseId };
}

for (const reason of ["abuse", "legal"] as const) {
  test(`a vendor suspended for ${reason} keeps charging the renewals of its customers`, async () => {
    const { shop, accountId, world, paid, order, licenseId } = await subscribedShop();
    const paidThrough = (await licenseRow(licenseId)).paidThroughAt?.getTime() ?? 0;
    await suspend(shop.vendorId, reason);
    const renewal = world.renew(paid.subscriptionId, order.amount, "paid");
    const answer = await sendConnect({
      id: world.id("evt"),
      type: "invoice.paid",
      object: renewal.invoiceId,
      account: accountId,
    });
    expect([answer.status, answer.json]).toEqual([200, { received: true }]);
    await runDueSyncs(harness.deps);
    const renewed = await licenseRow(licenseId);
    expect(renewed.status).toBe("active");
    expect(renewed.paidThroughAt?.getTime()).toBeGreaterThan(paidThrough);
    expect(renewed.paidThroughAt?.getTime()).toBe(
      (stripe.invoices.get(renewal.invoiceId)?.lines.data[0]?.period.end ?? 0) * 1000,
    );
  });
}

test("a suspended vendor opens no new checkout, and its customers can still reach their billing portal", async () => {
  const { shop, buyer, licenseId } = await subscribedShop();
  await suspend(shop.vendorId, "abuse");
  const refused = await harness.request(
    null,
    "POST",
    `http://${shop.host}/v1/store/${shop.slug}/checkout`,
    { storePlanId: shop.preset, interval: "P1M", instances: 1 },
    { headers: { origin: `http://${shop.host}`, cookie: buyer.cookie, "x-store-mode": "test" } },
  );
  expect([refused.status, (refused.json as { code?: string }).code]).toEqual([403, "vendor_suspended"]);
  const billing = await visit(shop.host, buyer.cookie)("POST", `/v1/portal/licenses/${licenseId}/billing-portal`);
  expect(billing.status).toBe(200);
});

async function linksOf(shop: Shop) {
  const response = await harness.request(null, "GET", `/v1/public/links?product=${shop.productId}&mode=test`);
  expect(response.status).toBe(200);
  const { storeUrl, portalUrl } = response.json as { storeUrl: string; portalUrl: string };
  return { storeUrl, portalUrl };
}

test("without a domain of its own a vendor sells on its host; a verified domain takes over until it fails", async () => {
  const shop = await shopInCloud();
  await harness.db.delete(productHosts).where(eq(productHosts.productId, shop.productId));
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: true })
    .where(eq(storeSettings.productId, shop.productId));
  const host = await vendorHostOf(shop.vendorId);
  const onVendorHost = {
    storeUrl: `http://${host}/test/store/${shop.slug}`,
    portalUrl: `http://${host}/test/portal/${shop.slug}`,
  };
  expect(await linksOf(shop)).toEqual(onVendorHost);
  const brand = await makeBrand(shop.ctx);
  const domain = await makeBrandDomain(shop.ctx, {
    brand,
    host: "shop.vendor.test",
    status: "verified",
    verifiedAt: harness.clock.now(),
  });
  expect(await linksOf(shop)).toEqual({
    storeUrl: `http://shop.vendor.test/test/${shop.slug}`,
    portalUrl: `http://shop.vendor.test/test/portal/${shop.slug}`,
  });
  await harness.db.update(brandDomains).set({ status: "failed" }).where(eq(brandDomains.id, domain.id));
  expect(await linksOf(shop)).toEqual(onVendorHost);
});
