import { afterEach, beforeEach, expect, test } from "bun:test";
import { contacts } from "@marquekey/db/customers";
import { resellerIssuers, resellerMembers } from "@marquekey/db/enterprise/resellers";
import { instanceLicense } from "@marquekey/db/instance";
import { invitations } from "@marquekey/db/invitations";
import { plans } from "@marquekey/db/plans";
import { productModes, products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { storeSettings } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct, makeProductHost } from "@marquekey/db/testing/products.factory";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { parseCompactJws, signInstanceRequest } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  generateKeyPair,
  issuerRequestFor,
  RESELLER_CAPABILITIES,
  resellerCertificatePolicy,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, desc, eq } from "drizzle-orm";
import { activationFixtures, type Licensed, newInstance } from "../../activations/testing/activations.fixtures.ts";
import { mailsOf } from "../../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { STORE_MODE_HEADER, STORE_SURFACE_HEADER } from "../../infra/host-routing.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { signWebhookPayload } from "../../infra/stripe.ts";
import { eventsOf } from "../../infra/testing/fixtures.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { runDueSyncs } from "../../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  eventBody,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  type Shop,
  StripeWorld,
  secretOf,
} from "../../stripe-events/testing/stripe-events.fixtures.ts";
import { rootSigner } from "../../trust/testing/trust.fixtures.ts";
import { closeEndedRenewals, renewRequestedCertificates } from "./resellers.plans.ts";
import { checkResellerCertificates } from "./resellers.renewal.ts";

const harness = useHarness("reseller_plans");
const random = seededRandom("reseller-plans");
const fixtures = activationFixtures(harness);
let stripe: FakeStripe;
let worlds = 0;
let seeds = 0;
let marquekey: MarquekeyIssuer[] = [];

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(async () => {
  await Promise.all(marquekey.map((issuer) => issuer.close()));
  marquekey = [];
  await harness.db.delete(instanceLicense);
});

const world = () => new StripeWorld(stripe, `r${worlds++}x`);

interface PlanOptions {
  topology?: "tenant" | "server";
  features?: string[];
  wildcard?: boolean;
  limits?: Record<string, number>;
  maxActivations?: number;
  documentSeconds?: number;
  termDefault?: "fixed" | "perpetual";
  onceAmount?: number;
}

async function resellerPlan(s: Shop, options: PlanOptions = {}) {
  seeds += 1;
  const plan = await harness.request(s.owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: `partner-${seeds}`,
    name: `Partner ${seeds}`,
    kind: "reseller",
    features: options.features ?? ["reports"],
    wildcard: options.wildcard ?? false,
    limits: options.limits ?? { seats: 50 },
    maxActivations: options.maxActivations ?? 5,
    documentSeconds: options.documentSeconds ?? 30 * SECONDS.day,
    termDefault: options.termDefault ?? "fixed",
    metadata: { reseller: { topology: options.topology ?? "tenant" } },
  });
  expect([plan.status, plan.status < 300 ? "" : plan.text]).toEqual([201, ""]);
  const planId = (plan.json as { id: string }).id;
  const price = await harness.request(s.owner, "POST", "/v1/prices", {
    productId: s.productId,
    kind: "plan",
    planId,
    monthlyAmount: 19_900,
    ...(options.onceAmount === undefined ? {} : { onceAmount: options.onceAmount }),
  });
  const preset = await harness.request(s.owner, "POST", "/v1/store-plans", {
    productId: s.productId,
    planId,
    nameLabels: { en: "Become a reseller" },
    isPublished: true,
  });
  expect([price.status, preset.status]).toEqual([201, 201]);
  return { planId, storePlanId: (preset.json as { id: string }).id };
}

async function resellerShop() {
  const s = await openShop(harness, random);
  await harness.db.update(storeSettings).set({ portalEnabled: true }).where(eq(storeSettings.productId, s.productId));
  const trust = await harness.request(s.owner, "GET", `/v1/products/${s.productId}/modes/test/root`);
  expect(trust.status).toBe(200);
  return { ...s, publicKey: (trust.json as { root: { publicKey: string } }).root.publicKey };
}

type ResellerShop = Awaited<ReturnType<typeof resellerShop>>;

async function completed(s: ResellerShop, w: StripeWorld, session: string) {
  const response = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: session,
  });
  expect(response.status).toBe(200);
}

async function buyPlan(s: ResellerShop, storePlanId: string) {
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "P1M", instances: 1 });
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await completed(s, w, paid.sessionId);
  const after = await orderRow(harness, order.id);
  return { who, order: after, paid, w };
}

async function resellerRow(id: string | null) {
  const [row] = await harness.db
    .select()
    .from(resellers)
    .where(eq(resellers.id, id ?? ""));
  if (!row) {
    throw new Error(`no reseller ${id}`);
  }
  return row;
}

async function activeIssuer(resellerId: string) {
  const [row] = await harness.db
    .select()
    .from(resellerIssuers)
    .where(and(eq(resellerIssuers.resellerId, resellerId), eq(resellerIssuers.status, "active")))
    .orderBy(desc(resellerIssuers.createdAt));
  return row;
}

function certificateClaims(token: string | null | undefined) {
  return parseCompactJws(token ?? "", ISSUER_TYP).payload as unknown as {
    aud: string;
    features: string[];
    limits: Record<string, number>;
    mdl: number;
    mac: number;
    cap: string[];
    exp: number;
  };
}

function tokenOfMail(text: string) {
  const match = /token=(mk_inv_[A-Za-z0-9_-]+)/.exec(text);
  if (!match?.[1]) {
    throw new Error("no invitation token in the mail");
  }
  return match[1];
}

function resellerAdmin(s: Shop, id: string): TestPrincipal {
  return {
    vendorId: s.vendorId,
    mode: "test",
    resellerId: id,
    credential: "cookie",
    resellerRole: "reseller_admin",
  };
}

async function verifiedHost(s: Shop, id: string) {
  const ctx = createFixtureContext(harness.sql, {
    seed: `reseller-plans:host:${id}`,
    tenant: { vendorId: s.vendorId, productId: s.productId, mode: "test", resellerId: id },
  });
  return (await makeProductHost(ctx, { verifiedAt: harness.clock.now() })).host;
}

async function sell(s: Shop, seller: TestPrincipal, body: Record<string, unknown> = {}) {
  seeds += 1;
  const plan = await harness.request(seller, "POST", "/v1/plans", {
    productId: s.productId,
    slug: `client-${seeds}`,
    name: "Client plan",
    features: ["reports"],
    limits: { seats: 40 },
    maxActivations: 3,
    ...body,
  });
  const customer = await harness.request(seller, "POST", "/v1/customers", { name: `Client ${seeds}` });
  return { plan, customer };
}

async function issue(s: Shop, seller: TestPrincipal) {
  const { plan, customer } = await sell(s, seller);
  expect([plan.status, plan.status < 300 ? "" : plan.text]).toEqual([201, ""]);
  const license = await harness.request(seller, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
  expect([license.status, license.status < 300 ? "" : license.text]).toEqual([201, ""]);
  return license.json as { license: { id: string }; licenseKey: string };
}

function licensedOf(s: Shop, sold: { license: { id: string }; licenseKey: string }): Licensed {
  return {
    scope: { vendorId: s.vendorId, productId: s.productId, mode: "test" },
    license: { id: sold.license.id },
    licenseKey: sold.licenseKey,
  } as unknown as Licensed;
}

async function refreshAt(host: string, licenseId: string, instance: Awaited<ReturnType<typeof newInstance>>) {
  harness.clock.advance(SECONDS.minute * 1000);
  const headers = await signInstanceRequest({
    method: "POST",
    url: "http://localhost/v1/instance/refresh",
    body: "{}",
    license: licenseId,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: fixtures.now(),
  });
  return harness.request(null, "POST", `http://${host}/v1/instance/refresh`, {}, { headers });
}

async function serverRequest(s: Shop, sub: string) {
  const key = await generateKeyPair();
  return issuerRequestFor({
    key,
    product: s.productId,
    mode: "test",
    sub,
    want: { cap: [...RESELLER_CAPABILITIES], features: ["*"], limits: {}, mdl: 90 * SECONDS.day, mac: 1000 },
    now: numericDate(harness.clock.now()),
  });
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  marquekey.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
}

const OPERATOR: TestPrincipal = {
  vendorId: fixtureId(seededRandom("reseller-plans-operator"), "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};

async function installLicense(
  app: ReturnType<typeof harness.withRoutes>,
  issuer: MarquekeyIssuer,
  resellersLimit: number,
) {
  const offline = await app.request(OPERATOR, "POST", "/v1/marquekey-license/offline-request", {
    licenseKey: "mk_lic_live_correct-horse-battery-staple",
  });
  const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
    features: ["resellers.issuers"],
    limits: { resellers: resellersLimit },
  });
  return (await app.request(OPERATOR, "POST", "/v1/marquekey-license/install", { bundle })).status;
}

async function licensedApp(resellersLimit: number) {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  marquekey.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  expect(await installLicense(app, issuer, resellersLimit)).toBe(200);
  return { app, issuer };
}

function deliverTo(
  app: ReturnType<typeof harness.withRoutes>,
  s: ResellerShop,
  input: { id: string; type: string; object: string },
) {
  const body = eventBody(input, harness.clock.now());
  const signature = signWebhookPayload(secretOf(stripe, s.connectionId), JSON.stringify(body), harness.clock.now());
  return app.request(null, "POST", `/v1/stripe/webhook/${s.connectionId}`, body, {
    headers: { "stripe-signature": signature },
  });
}

test("a reseller plan says its topology, is never floating and never issues a license", async () => {
  const s = await resellerShop();
  const base = { productId: s.productId, name: "Partner", kind: "reseller" };
  const noTopology = await harness.request(s.owner, "POST", "/v1/plans", { ...base, slug: "partner-a" });
  expect(noTopology.status).toBe(400);
  const reseller = { reseller: { topology: "tenant" } };
  const floating = await harness.request(s.owner, "POST", "/v1/plans", {
    ...base,
    slug: "partner-b",
    licensingModel: "floating",
    metadata: reseller,
  });
  expect(floating.status).toBe(400);
  const created = await harness.request(s.owner, "POST", "/v1/plans", {
    ...base,
    slug: "partner-c",
    wildcard: true,
    metadata: reseller,
  });
  expect(created.json).toMatchObject({ kind: "reseller", metadata: reseller });
  const planId = (created.json as { id: string }).id;
  const patched = await harness.request(s.owner, "PATCH", `/v1/plans/${planId}`, { metadata: null });
  expect(patched.status).toBe(400);
  const customer = await harness.request(s.owner, "POST", "/v1/customers", { name: "Direct" });
  const license = await harness.request(s.owner, "POST", "/v1/licenses", {
    planId,
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
  expect(license.status).toBe(400);
  const buyer = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const partner = resellerAdmin(s, buyer.order.soldResellerId as string);
  const nested = await harness.request(partner, "POST", "/v1/plans", {
    ...base,
    slug: "partner-d",
    metadata: reseller,
  });
  expect(nested.status).toBe(403);
});

test("buying a tenant plan creates the reseller, signs the ceiling of the plan and invites the buyer", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s, { maxActivations: 7, documentSeconds: 40 * SECONDS.day });
  const catalog = await harness.request(null, "GET", `http://${s.host}/v1/store/${s.slug}/catalog`);
  const presets = (catalog.json as { plans: { id: string; kind: string }[] }).plans;
  expect(presets.find((preset) => preset.id === storePlanId)?.kind).toBe("reseller");
  const twoInstances = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/store/${s.slug}/checkout`,
    { storePlanId, interval: "P1M", instances: 2 },
    {
      headers: {
        origin: `http://${s.host}`,
        cookie: (await newBuyer(harness, s, random)).cookie,
      },
    },
  );
  expect(twoInstances.json).toMatchObject({ code: "invalid_terms" });
  const { who, order, paid } = await buyPlan(s, storePlanId);
  expect(order).toMatchObject({ status: "paid", kind: "reseller", licenseId: null });
  const row = await resellerRow(order.soldResellerId);
  expect(row).toMatchObject({ topology: "tenant", status: "active", planId, contactEmail: who.email });
  const issuer = await activeIssuer(row.id);
  const claims = certificateClaims(issuer?.certificate);
  expect(claims).toMatchObject({
    aud: s.productId,
    features: ["reports"],
    limits: { seats: 50 },
    mac: 7,
    mdl: 40 * SECONDS.day,
    cap: [...RESELLER_CAPABILITIES],
  });
  const [subscription] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  expect(subscription).toMatchObject({ kind: "reseller", licenseId: null, resellerId: row.id });
  expect((await eventsOf(harness, s.vendorId, "reseller.created")).map((event) => event.data)).toMatchObject([
    { via: "plan", planId },
  ]);
  await runDueSyncs(harness.deps);
  expect((await resellerRow(row.id)).renewalRequestedAt).toBeNull();
  const listed = await harness.request(s.owner, "GET", "/v1/orders");
  expect((listed.json as { data: { id: string }[] }).data.map((item) => item.id)).toContain(order.id);
  const theirs = await harness.request(resellerAdmin(s, row.id), "GET", "/v1/orders");
  expect(theirs.status).toBe(200);
  expect((theirs.json as { data: { id: string }[] }).data.map((item) => item.id)).not.toContain(order.id);
});

test("the invitation of the buyer makes a reseller_admin and the vendor invitations stay apart", async () => {
  const s = await resellerShop();
  const { order, who } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  const mails = await mailsOf(harness, s.vendorId);
  const mail = mails.find((item) => item.to === who.email && item.text.includes("mk_inv_"));
  const token = tokenOfMail(mail?.text ?? "");
  const [stored] = await harness.db.select().from(invitations).where(eq(invitations.resellerId, id));
  expect(stored).toMatchObject({ email: who.email, resellerRole: "reseller_admin", invitedBy: null });
  const vendorList = await harness.request(s.owner, "GET", "/v1/invitations");
  expect((vendorList.json as { data: unknown[] }).data).toHaveLength(0);
  const accepted = await harness.request(null, "POST", "/v1/invitations/accept", {
    token,
    name: "Ada",
    password: "correct horse battery",
  });
  expect(accepted.status, accepted.text).toBe(200);
  const members = await harness.db.select().from(resellerMembers).where(eq(resellerMembers.resellerId, id));
  expect(members).toMatchObject([{ role: "reseller_admin" }]);
  const listed = await harness.request(s.owner, "GET", `/v1/resellers/${id}/members`);
  expect((listed.json as { data: { email: string }[] }).data.map((member) => member.email)).toEqual([who.email]);
});

test("the reseller sells inside its ceiling, an instance verifies with the vendor root and above it answers 422", async () => {
  const s = await resellerShop();
  const { order } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  const host = await verifiedHost(s, id);
  const admin = resellerAdmin(s, id);
  const above = await sell(s, admin, { limits: { seats: 51 } });
  expect(above.plan.json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  const manyPlaces = await sell(s, admin, { maxActivations: 6 });
  expect(manyPlaces.plan.json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  const sold = await issue(s, admin);
  const instance = await newInstance();
  const request = await fixtures.activationRequest(licensedOf(s, sold), instance);
  const activated = await harness.request(null, "POST", `http://${host}/v1/instance/activate`, {
    request: request.token,
  });
  expect([activated.status, activated.status < 300 ? "" : activated.text]).toEqual([201, ""]);
  const bundle = (activated.json as { bundle: string }).bundle;
  const verified = await verifyBundle(bundle, {
    product: s.productId,
    roots: [s.publicKey],
    instance: instance.jkt,
    now: fixtures.now(),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect(verified).toBeDefined();
});

test("each paid invoice extends the certificate once, by the job, with the webhook event", async () => {
  const s = await resellerShop();
  const { order, paid, w } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  await runDueSyncs(harness.deps);
  const before = certificateClaims((await activeIssuer(id))?.certificate);
  harness.clock.advance(31 * SECONDS.day * 1000);
  const renewal = w.renew(paid.subscriptionId, order.amount, "paid");
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "invoice.paid",
    object: renewal.invoiceId,
  });
  expect(delivered.status).toBe(200);
  await runDueSyncs(harness.deps);
  expect((await resellerRow(id)).renewalRequestedAt).not.toBeNull();
  await renewRequestedCertificates(harness.deps);
  const after = certificateClaims((await activeIssuer(id))?.certificate);
  expect(after.exp).toBeGreaterThan(before.exp);
  expect((await resellerRow(id)).renewalRequestedAt).toBeNull();
  const renewed = await eventsOf(harness, s.vendorId, "reseller.certificate_renewed");
  expect(renewed.map((event) => event.data)).toMatchObject([{ resellerId: id, previousExp: before.exp }]);
  await renewRequestedCertificates(harness.deps);
  expect(await eventsOf(harness, s.vendorId, "reseller.certificate_renewed")).toHaveLength(1);
});

test("an unpaid renewal does not extend the certificate; its late payment does", async () => {
  const s = await resellerShop();
  const { order, paid, w } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  await runDueSyncs(harness.deps);
  harness.clock.advance(31 * SECONDS.day * 1000);
  const open = w.renew(paid.subscriptionId, order.amount, "open");
  await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "invoice.payment_failed",
    object: open.invoiceId,
  });
  await runDueSyncs(harness.deps);
  expect((await resellerRow(id)).renewalRequestedAt).toBeNull();
  const invoice = stripe.invoices.get(open.invoiceId);
  if (invoice) {
    invoice.status = "paid";
  }
  const subscription = stripe.subscriptions.get(paid.subscriptionId);
  if (subscription) {
    subscription.status = "active";
  }
  await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "invoice.paid", object: open.invoiceId });
  await runDueSyncs(harness.deps);
  expect((await resellerRow(id)).renewalRequestedAt).not.toBeNull();
});

test("ending the subscription ends the reseller, keeps its instances refreshing and revokes nothing", async () => {
  const s = await resellerShop();
  const { order, paid, w } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  const host = await verifiedHost(s, id);
  const admin = resellerAdmin(s, id);
  const sold = await issue(s, admin);
  const instance = await newInstance();
  const request = await fixtures.activationRequest(licensedOf(s, sold), instance);
  const activated = await harness.request(null, "POST", `http://${host}/v1/instance/activate`, {
    request: request.token,
  });
  expect(activated.status).toBe(201);
  await runDueSyncs(harness.deps);
  const subscription = stripe.subscriptions.get(paid.subscriptionId);
  if (subscription) {
    subscription.status = "canceled";
  }
  await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "customer.subscription.deleted",
    object: paid.subscriptionId,
  });
  await runDueSyncs(harness.deps);
  expect(await resellerRow(id)).toMatchObject({ status: "ended" });
  expect(await activeIssuer(id)).toMatchObject({ status: "active" });
  expect((await eventsOf(harness, s.vendorId, "reseller.issuer_revoked")).length).toBe(0);
  expect((await eventsOf(harness, s.vendorId, "reseller.ended")).map((event) => event.data)).toMatchObject([
    { resellerId: id, reason: "subscription_ended" },
  ]);
  expect((await refreshAt(host, sold.license.id, instance)).status).toBe(200);
  const customer = await harness.request(admin, "POST", "/v1/customers", { name: "Too late" });
  const blocked = await harness.request(admin, "POST", "/v1/licenses", {
    planId: (await harness.request(admin, "GET", "/v1/plans")).json
      ? ((await harness.request(admin, "GET", "/v1/plans")).json as { data: { id: string }[] }).data[0]?.id
      : "",
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
  expect(blocked.json).toMatchObject({ code: "reseller_inactive" });
});

test("a server plan stays pending until the request goes up by the portal and delivers the exchange token", async () => {
  const s = await resellerShop();
  const { storePlanId } = await resellerPlan(s, { topology: "server" });
  const { order, who } = await buyPlan(s, storePlanId);
  const id = order.soldResellerId as string;
  expect(await resellerRow(id)).toMatchObject({ topology: "server", status: "pending_certificate" });
  expect((await resellerRow(id)).exchangeTokenHash).not.toBeNull();
  const mail = (await mailsOf(harness, s.vendorId)).find(
    (item) => item.to === who.email && item.text.includes("mk_rsx_"),
  );
  expect(mail).toBeDefined();
  const portal = { headers: { origin: `http://${s.host}`, cookie: who.cookie } };
  const listed = await harness.request(null, "GET", `http://${s.host}/v1/portal/resellers`, undefined, portal);
  expect((listed.json as { data: unknown[] }).data).toMatchObject([
    { id, status: "pending_certificate", canUploadRequest: true, canManageBilling: true },
  ]);
  const uploaded = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
    { request: await serverRequest(s, "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R9") },
    portal,
  );
  expect([uploaded.status, uploaded.status < 300 ? "" : uploaded.text]).toEqual([200, ""]);
  expect(uploaded.json).toMatchObject({ status: "active" });
  expect(await resellerRow(id)).toMatchObject({ status: "active" });
  const claims = certificateClaims((await activeIssuer(id))?.certificate);
  expect(claims).toMatchObject({ features: ["reports"], mac: 5 });
  const other = await newBuyer(harness, s, random);
  const foreign = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
    { request: await serverRequest(s, "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R8") },
    { headers: { origin: `http://${s.host}`, cookie: other.cookie } },
  );
  expect(foreign.status).toBe(404);
});

test("a viewer contact sees its reseller without actions and a portal turned off hides it", async () => {
  const s = await resellerShop();
  const { order, who } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  await harness.db.update(contacts).set({ portalRole: "viewer" }).where(eq(contacts.customerId, who.customerId));
  const portal = { headers: { origin: `http://${s.host}`, cookie: who.cookie } };
  const list = () => harness.request(null, "GET", `http://${s.host}/v1/portal/resellers`, undefined, portal);
  expect(((await list()).json as { data: unknown[] }).data).toMatchObject([
    { id, canUploadRequest: false, canManageBilling: false },
  ]);
  const refused = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
    { request: await serverRequest(s, "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R5") },
    portal,
  );
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([403, "portal_forbidden"]);
  await harness.db.update(storeSettings).set({ portalEnabled: false }).where(eq(storeSettings.productId, s.productId));
  expect(((await list()).json as { data: unknown[] }).data).toEqual([]);
});

test("the billing portal of a reseller comes back to the resellers page with the portal base path", async () => {
  const s = await resellerShop();
  const { order, who } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  const portal = { headers: { origin: `http://${s.host}`, cookie: who.cookie, [STORE_SURFACE_HEADER]: "portal" } };
  const path = `http://${s.host}/v1/portal/resellers/${id}/billing-portal`;
  const opened = await harness.request(null, "POST", path, undefined, portal);
  expect([opened.status, opened.status < 300 ? "" : opened.text]).toEqual([200, ""]);
  expect(stripe.billingPortalSessions.at(-1)?.params.return_url).toBe(`http://${s.host}/portal/resellers`);
});

test("the portal of the vendor leaves out the resellers of an archived product", async () => {
  const s = await resellerShop();
  const { order, who } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  const brand = await makeBrand(s.ctx, { isDefault: false });
  const host = `portal-${id.slice(-8).toLowerCase()}.vendor-archive.test`;
  await makeBrandDomain(s.ctx, { brand, host, purpose: "portal", status: "verified", verifiedAt: harness.clock.now() });
  const portal = { headers: { origin: `http://${host}`, cookie: who.cookie, [STORE_MODE_HEADER]: "test" } };
  const list = () => harness.request(null, "GET", `http://${host}/v1/portal/resellers`, undefined, portal);
  const shown = await list();
  expect([shown.status, (shown.json as { data: { id: string }[] }).data?.map((row) => row.id)]).toEqual([200, [id]]);
  const other = { ...s.ctx, tenant: { ...s.ctx.tenant, productId: fixtureId(random, "prd_") } };
  await makeProduct(other);
  await harness.db
    .insert(storeSettings)
    .values({ vendorId: s.vendorId, productId: other.tenant.productId, mode: "test", portalEnabled: true })
    .onConflictDoUpdate({
      target: [storeSettings.vendorId, storeSettings.productId, storeSettings.mode],
      set: { portalEnabled: true },
    });
  await harness.db.update(products).set({ archivedAt: harness.clock.now() }).where(eq(products.id, s.productId));
  const listed = await list();
  expect([listed.status, (listed.json as { data: unknown[] }).data]).toEqual([200, []]);
  const uploaded = await harness.request(
    null,
    "POST",
    `http://${host}/v1/portal/resellers/${id}/certificate-request`,
    { request: await serverRequest(s, "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R5") },
    portal,
  );
  expect(uploaded.status).toBe(404);
  expect(await resellerRow(id)).toMatchObject({ status: "pending_certificate" });
});

test("the exchange token of an assignment never certifies a key; the owner uploads the request", async () => {
  const s = await resellerShop();
  const { planId } = await resellerPlan(s, { topology: "server" });
  const created = await harness.request(s.owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "assigned-server",
    name: "Assigned",
    contactEmail: "ops@assigned.example",
    planId,
  });
  expect([created.status, created.status < 300 ? "" : created.text]).toEqual([201, ""]);
  const view = created.json as { id: string; exchangeToken: string; topology: string; status: string };
  expect(view).toMatchObject({ topology: "server", status: "pending_certificate" });
  const request = await serverRequest(s, "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R7");
  const byToken = await harness.request(
    null,
    "POST",
    "/v1/reseller-exchange/certificate-request",
    { request },
    { headers: { authorization: `Bearer ${view.exchangeToken}` } },
  );
  expect(byToken.status).toBe(404);
  expect(await activeIssuer(view.id)).toBeUndefined();
  const uploaded = await harness.request(s.owner, "POST", `/v1/resellers/${view.id}/csr`, { request });
  expect([uploaded.status, uploaded.status < 300 ? "" : uploaded.text]).toEqual([200, ""]);
  expect(await resellerRow(view.id)).toMatchObject({ status: "active" });
});

test("a suspended server reseller cannot upload a request by the portal", async () => {
  const s = await resellerShop();
  const { storePlanId } = await resellerPlan(s, { topology: "server" });
  const { order, who } = await buyPlan(s, storePlanId);
  const id = order.soldResellerId as string;
  const portal = { headers: { origin: `http://${s.host}`, cookie: who.cookie } };
  const upload = async (sub: string) =>
    harness.request(
      null,
      "POST",
      `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
      { request: await serverRequest(s, sub) },
      portal,
    );
  expect((await upload("rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R5")).status).toBe(200);
  const before = await activeIssuer(id);
  const suspended = await harness.request(s.owner, "POST", `/v1/resellers/${id}/suspend`);
  expect(suspended.json).toMatchObject({ status: "suspended" });
  const listed = await harness.request(null, "GET", `http://${s.host}/v1/portal/resellers`, undefined, portal);
  expect((listed.json as { data: unknown[] }).data).toMatchObject([
    { id, status: "suspended", canUploadRequest: false },
  ]);
  const refused = await upload("rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R4");
  expect([refused.status, refused.json]).toMatchObject([409, { code: "reseller_inactive" }]);
  expect(await activeIssuer(id)).toEqual(before);
  const issuers = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.resellerId, id));
  expect(issuers).toHaveLength(1);
});

test("in chain mode a sale stays pending and a paid invoice only warns inside the window", async () => {
  const s = await resellerShop();
  const { order, paid, w } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  await runDueSyncs(harness.deps);
  await harness.db.update(productModes).set({ trustMode: "chain" }).where(eq(productModes.productId, s.productId));
  const chained = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  expect(await resellerRow(chained.order.soldResellerId)).toMatchObject({ status: "pending_certificate" });
  const before = await activeIssuer(id);
  harness.clock.set(addDays(before?.exp ?? harness.clock.now(), -5));
  const renewal = w.renew(paid.subscriptionId, order.amount, "paid");
  await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "invoice.paid", object: renewal.invoiceId });
  await runDueSyncs(harness.deps);
  await renewRequestedCertificates(harness.deps);
  expect((await activeIssuer(id))?.certificate).toBe(before?.certificate as string);
  expect(
    (await eventsOf(harness, s.vendorId, "reseller.certificate_expiring")).map((event) => event.data),
  ).toMatchObject([{ resellerId: id }]);
});

test("in chain mode a server sale stays pending until the certificate of the root app is installed", async () => {
  const s = await resellerShop();
  const signer = await rootSigner(harness, { owner: s.owner, path: `/v1/products/${s.productId}/modes/test` } as never);
  await harness.db.update(productModes).set({ trustMode: "chain" }).where(eq(productModes.productId, s.productId));
  const { order, who } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  const kid = "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R6";
  const request = await serverRequest(s, kid);
  const uploaded = await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
    { request },
    { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
  );
  expect(uploaded.json).toMatchObject({ kid, status: "pending" });
  expect(await resellerRow(id)).toMatchObject({ status: "pending_certificate" });
  const now = numericDate(harness.clock.now());
  const { token } = await signIssuerCertificate(signer, {
    product: s.productId,
    request,
    policy: resellerCertificatePolicy({ features: ["reports"], limits: { seats: 50 }, mdl: SECONDS.day * 30, mac: 5 }),
    now,
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => kid,
    forceSub: true,
  });
  const installed = await harness.request(s.owner, "POST", `/v1/resellers/${id}/issuers/${kid}/certificate`, {
    certificate: token,
  });
  expect([installed.status, installed.status < 300 ? "" : installed.text]).toEqual([200, ""]);
  expect(await resellerRow(id)).toMatchObject({ status: "active" });
});

test("without resellers.issuers the root app certificate of a kid already certified installs and a new kid answers 403", async () => {
  const s = await resellerShop();
  const signer = await rootSigner(harness, { owner: s.owner, path: `/v1/products/${s.productId}/modes/test` } as never);
  await harness.db.update(productModes).set({ trustMode: "chain" }).where(eq(productModes.productId, s.productId));
  const { order, who } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  const kid = "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R6";
  const request = await serverRequest(s, kid);
  await harness.request(
    null,
    "POST",
    `http://${s.host}/v1/portal/resellers/${id}/certificate-request`,
    { request },
    { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
  );
  const certify = async (sub: string, issuerRequest: string) =>
    (
      await signIssuerCertificate(signer, {
        product: s.productId,
        request: issuerRequest,
        policy: resellerCertificatePolicy({ features: ["reports"], limits: {}, mdl: SECONDS.day * 30, mac: 5 }),
        now: numericDate(harness.clock.now()),
        lifetimeSeconds: 365 * SECONDS.day,
        graceSeconds: 0,
        newSub: () => sub,
        forceSub: true,
      })
    ).token;
  const install = (app: { request: typeof harness.request }, sub: string, certificate: string) =>
    app.request(s.owner, "POST", `/v1/resellers/${id}/issuers/${sub}/certificate`, { certificate });
  expect((await install(harness, kid, await certify(kid, request))).status).toBe(200);
  const newKid = "rsli_01JB7P9K2AQ3XWZ4Y5V6T7S8R7";
  const newRequest = await serverRequest(s, newKid);
  const uploaded = await harness.request(s.owner, "POST", `/v1/resellers/${id}/csr`, { request: newRequest });
  expect(uploaded.json).toMatchObject({ issuer: { kid: newKid, status: "pending" } });
  const locked = await lockedApp();
  harness.clock.advance(SECONDS.day * 1000);
  const renewed = await install(locked, kid, await certify(kid, request));
  expect([renewed.status, renewed.status < 300 ? "" : renewed.text]).toEqual([200, ""]);
  const refused = await install(locked, newKid, await certify(newKid, newRequest));
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
});

test("a plan archived while the buyer pays still delivers", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "P1M", instances: 1 });
  await harness.db.update(plans).set({ archivedAt: harness.clock.now() }).where(eq(plans.id, planId));
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await completed(s, w, paid.sessionId);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "paid" });
});

test("a reseller plan works in an environment, whose mode is not test", async () => {
  const s = await resellerShop();
  const created = await harness.request(s.owner, "POST", "/v1/environments", {
    productId: s.productId,
    slug: "staging",
    name: "Staging",
    color: "#336699",
  });
  expect([created.status, created.status < 300 ? "" : created.text]).toEqual([201, ""]);
  const owner = { ...s.owner, mode: "e_staging" } as TestPrincipal;
  const plan = await harness.request(owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: "partner-env",
    name: "Partner",
    kind: "reseller",
    wildcard: true,
    metadata: { reseller: { topology: "tenant" } },
  });
  expect([plan.status, plan.status < 300 ? "" : plan.text]).toEqual([201, ""]);
  const reseller = await harness.request(owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "env-partner",
    name: "Env partner",
    contactEmail: "ops@env.example",
    planId: (plan.json as { id: string }).id,
  });
  expect([reseller.status, reseller.status < 300 ? "" : reseller.text]).toEqual([201, ""]);
  expect(reseller.json).toMatchObject({ mode: "e_staging", status: "active" });
  const claims = parseCompactJws(
    (await activeIssuer((reseller.json as { id: string }).id))?.certificate ?? "",
    ISSUER_TYP,
  ).payload as unknown as { mod: string };
  expect(claims.mod).toBe("test");
});

test("a perpetual plan buys once and its certificate renews by itself until the reseller ends", async () => {
  const s = await resellerShop();
  const { storePlanId } = await resellerPlan(s, { termDefault: "perpetual", onceAmount: 500_000 });
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "perpetual", instances: 1 });
  const w = world();
  const paid = await w.payOnce(harness, order);
  await completed(s, w, paid.sessionId);
  const after = await orderRow(harness, order.id);
  const id = after.soldResellerId as string;
  expect(await resellerRow(id)).toMatchObject({ status: "active", paidThroughAt: null });
  const issued = await activeIssuer(id);
  harness.clock.set(addDays(issued?.exp ?? harness.clock.now(), -10));
  await checkResellerCertificates(harness.deps);
  expect(certificateClaims((await activeIssuer(id))?.certificate).exp).toBeGreaterThan(
    certificateClaims(issued?.certificate).exp,
  );
});

test("changing the plan back and forth reaches Stripe each time with its own key", async () => {
  const s = await resellerShop();
  const first = await resellerPlan(s);
  const { order, paid } = await buyPlan(s, first.storePlanId);
  const id = order.soldResellerId as string;
  const second = await resellerPlan(s, { limits: { seats: 10 } });
  for (const [planId, unitAmount] of [
    [second.planId, 29_900],
    [first.planId, 19_900],
    [second.planId, 29_900],
  ] as const) {
    const price = stripe.subscriptions.get(paid.subscriptionId)?.items.data[0]?.price;
    if (price) {
      price.currency = "usd";
      price.recurring = { interval: "month", interval_count: 1 };
    }
    const changed = await harness.request(s.owner, "POST", `/v1/resellers/${id}/plan`, { planId, unitAmount });
    expect([changed.status, changed.status < 300 ? "" : changed.text]).toEqual([200, ""]);
  }
  const keys = stripe.subscriptionUpdates.map((update) => update.idempotencyKey);
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(3);
  expect(stripe.subscriptions.get(paid.subscriptionId)?.items.data[0]?.price.unit_amount).toBe(29_900);
});

test("a lower plan signs a new certificate and clamps the next document, without revoking", async () => {
  const s = await resellerShop();
  const { order, paid } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  const price = stripe.subscriptions.get(paid.subscriptionId)?.items.data[0]?.price;
  if (price) {
    price.currency = "usd";
    price.recurring = { interval: "month", interval_count: 1 };
  }
  const host = await verifiedHost(s, id);
  const sold = await issue(s, resellerAdmin(s, id));
  const instance = await newInstance();
  const request = await fixtures.activationRequest(licensedOf(s, sold), instance);
  await harness.request(null, "POST", `http://${host}/v1/instance/activate`, { request: request.token });
  const lower = await resellerPlan(s, { limits: { seats: 10 } });
  const otherTopology = await resellerPlan(s, { topology: "server" });
  const refused = await harness.request(s.owner, "POST", `/v1/resellers/${id}/plan`, {
    planId: otherTopology.planId,
    unitAmount: 9900,
  });
  expect(refused.status).toBe(400);
  const noPrice = await harness.request(s.owner, "POST", `/v1/resellers/${id}/plan`, { planId: lower.planId });
  expect(noPrice.status).toBe(400);
  const changed = await harness.request(s.owner, "POST", `/v1/resellers/${id}/plan`, {
    planId: lower.planId,
    unitAmount: 9900,
  });
  expect([changed.status, changed.status < 300 ? "" : changed.text]).toEqual([200, ""]);
  expect(changed.json).toMatchObject({ planId: lower.planId, ceiling: { limits: { seats: 10 } } });
  expect(stripe.subscriptionUpdates.at(-1)?.params).toMatchObject({ proration_behavior: "none" });
  await renewRequestedCertificates(harness.deps);
  expect(certificateClaims((await activeIssuer(id))?.certificate).limits).toEqual({ seats: 10 });
  expect((await refreshAt(host, sold.license.id, instance)).status).toBe(200);
  expect(await eventsOf(harness, s.vendorId, "license.limit_clamped")).toHaveLength(1);
  expect(await eventsOf(harness, s.vendorId, "reseller.issuer_revoked")).toHaveLength(0);
});

test("editing the plan reaches the certificate on the next paid invoice", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s);
  const { order, paid, w } = await buyPlan(s, storePlanId);
  const id = order.soldResellerId as string;
  await runDueSyncs(harness.deps);
  const edited = await harness.request(s.owner, "PATCH", `/v1/plans/${planId}`, { limits: { seats: 90 } });
  expect(edited.status).toBe(200);
  harness.clock.advance(31 * SECONDS.day * 1000);
  const renewal = w.renew(paid.subscriptionId, order.amount, "paid");
  await deliver(harness, stripe, s.connectionId, { id: w.id("evt"), type: "invoice.paid", object: renewal.invoiceId });
  await runDueSyncs(harness.deps);
  await renewRequestedCertificates(harness.deps);
  expect(certificateClaims((await activeIssuer(id))?.certificate).limits).toEqual({ seats: 90 });
  const ceiling = await harness.request(s.owner, "PATCH", `/v1/resellers/${id}`, {
    ceiling: { features: ["reports"], limits: {} },
  });
  expect(ceiling.status).toBe(400);
});

test("assigning a tenant plan signs at once and invites the contact", async () => {
  const s = await resellerShop();
  const { planId } = await resellerPlan(s);
  const created = await harness.request(s.owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "assigned",
    name: "Assigned",
    contactEmail: "ops@assigned.example",
    planId,
  });
  expect(created.json).toMatchObject({ status: "active", planId, exchangeToken: null, topology: "tenant" });
  const [invitation] = await harness.db
    .select()
    .from(invitations)
    .where(eq(invitations.resellerId, (created.json as { id: string }).id));
  expect(invitation).toMatchObject({ email: "ops@assigned.example", resellerRole: "reseller_admin" });
  const both = await harness.request(s.owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "assigned-two",
    name: "Assigned",
    contactEmail: "ops@assigned.example",
    planId,
    topology: "server",
    ceiling: { features: [], limits: {} },
  });
  expect(both.json).toMatchObject({ topology: "tenant", ceiling: { features: ["reports"], limits: { seats: 50 } } });
});

test("a dispute suspends the reseller and stops its plan subscription, a refund only records it", async () => {
  const s = await resellerShop();
  const { order, paid, w } = await buyPlan(s, (await resellerPlan(s, { topology: "server" })).storePlanId);
  const id = order.soldResellerId as string;
  w.refund(paid.first.chargeId, 100);
  await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "charge.refunded",
    object: paid.first.chargeId,
  });
  expect(await resellerRow(id)).toMatchObject({ status: "pending_certificate" });
  const disputed = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "charge.dispute.created",
    object: w.dispute(paid.first.chargeId),
  });
  expect(disputed.status).toBe(200);
  expect(await resellerRow(id)).toMatchObject({ status: "suspended" });
  expect(stripe.subscriptionUpdates.map((update) => [update.id, update.params])).toEqual([
    [paid.subscriptionId, { cancel_at_period_end: true }],
  ]);
  const ended = await harness.request(s.owner, "POST", `/v1/resellers/${id}/end`);
  expect(ended.json).toMatchObject({ status: "ended" });
  expect(stripe.subscriptionUpdates.map((update) => update.params)).toEqual([
    { cancel_at_period_end: true },
    { cancel_at_period_end: true },
  ]);
});

test("a subscription of its clients closes when the plan of an ended reseller ends", async () => {
  const s = await resellerShop();
  const { order, paid } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  await harness.db
    .update(resellers)
    .set({ status: "ended" })
    .where(eq(resellers.id, order.soldResellerId as string));
  await closeEndedRenewals(harness.deps);
  expect(stripe.subscriptionUpdates.map((update) => update.id)).toEqual([paid.subscriptionId]);
  await closeEndedRenewals(harness.deps);
  expect(stripe.subscriptionUpdates).toHaveLength(1);
});

test("without resellers.issuers the plan is not sold, a paid checkout still creates the reseller", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "P1M", instances: 1 });
  const locked = await lockedApp();
  const catalog = await locked.request(null, "GET", `http://${s.host}/v1/store/${s.slug}/catalog`);
  const presets = (catalog.json as { plans: { id: string }[] }).plans;
  expect(presets.map((preset) => preset.id)).not.toContain(storePlanId);
  const closed = await locked.request(
    null,
    "POST",
    `http://${s.host}/v1/store/${s.slug}/checkout`,
    { storePlanId, interval: "P1Y", instances: 1 },
    { headers: { origin: `http://${s.host}`, cookie: who.cookie } },
  );
  expect(closed.json).toMatchObject({ code: "plan_not_purchasable" });
  const assigned = await locked.request(s.owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "assigned",
    name: "Assigned",
    contactEmail: "ops@assigned.example",
    planId,
  });
  expect(assigned.json).toMatchObject({ code: "feature_not_licensed" });
  const created = await locked.request(s.owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: "partner-locked",
    name: "Locked",
    kind: "reseller",
    metadata: { reseller: { topology: "tenant" } },
  });
  expect(created.json).toMatchObject({ code: "feature_not_licensed" });
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const response = await deliverTo(locked, s, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(response.status).toBe(200);
  const fulfilled = await orderRow(harness, order.id);
  expect(fulfilled).toMatchObject({ status: "paid" });
  expect(await resellerRow(fulfilled.soldResellerId)).toMatchObject({ status: "active" });
});

test("a paid checkout of a reseller plan creates its reseller even when the resellers limit is full", async () => {
  const s = await resellerShop();
  const { storePlanId } = await resellerPlan(s);
  const first = await newBuyer(harness, s, random);
  const second = await newBuyer(harness, s, random);
  const firstOrder = await placeOrder(harness, s, first, { storePlanId, interval: "P1M", instances: 1 });
  const secondOrder = await placeOrder(harness, s, second, { storePlanId, interval: "P1M", instances: 1 });
  const licensed = await licensedApp(1);
  const manual = (slug: string) =>
    licensed.app.request(s.owner, "POST", "/v1/resellers", {
      productId: s.productId,
      slug,
      name: slug,
      topology: "tenant",
      contactEmail: `ops@${slug}.example`,
      ceiling: { features: ["*"], limits: {}, mac: 10 },
    });
  expect((await manual("full")).status).toBe(201);
  expect((await manual("over")).json).toMatchObject({ code: "marquekey_limit_reached" });
  const w = world();
  const firstPaid = await w.paySubscription(harness, firstOrder, harness.clock.now());
  const secondPaid = await w.paySubscription(harness, secondOrder, harness.clock.now());
  for (const session of [firstPaid.sessionId, secondPaid.sessionId]) {
    const event = { id: w.id("evt"), type: "checkout.session.completed", object: session };
    expect((await deliverTo(licensed.app, s, event)).status).toBe(200);
  }
  for (const order of [firstOrder, secondOrder]) {
    const fulfilled = await orderRow(harness, order.id);
    expect(fulfilled).toMatchObject({ status: "paid", mismatchReason: null });
    expect(await resellerRow(fulfilled.soldResellerId)).toMatchObject({ status: "active" });
  }
  const sold = await harness.db.select({ id: resellers.id }).from(resellers).where(eq(resellers.vendorId, s.vendorId));
  expect(sold).toHaveLength(3);
});

test("retrying a paid reseller order creates its reseller even when the resellers limit is full", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "P1M", instances: 1 });
  const licensed = await licensedApp(1);
  const full = await licensed.app.request(s.owner, "POST", "/v1/resellers", {
    productId: s.productId,
    slug: "full",
    name: "Full",
    topology: "tenant",
    contactEmail: "ops@full.example",
    ceiling: { features: ["*"], limits: {}, mac: 10 },
  });
  expect(full.status).toBe(201);
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await harness.db.update(plans).set({ kind: "license" }).where(eq(plans.id, planId));
  const event = { id: w.id("evt"), type: "checkout.session.completed", object: paid.sessionId };
  expect((await deliverTo(licensed.app, s, event)).status).toBe(200);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "mismatch" });
  await harness.db.update(plans).set({ kind: "reseller" }).where(eq(plans.id, planId));
  const retried = await licensed.app.request(s.owner, "POST", `/v1/orders/${order.id}/retry`);
  expect([retried.status, retried.status < 300 ? "" : retried.text]).toEqual([200, ""]);
  const fulfilled = await orderRow(harness, order.id);
  expect(fulfilled).toMatchObject({ status: "paid" });
  expect(await resellerRow(fulfilled.soldResellerId)).toMatchObject({ status: "active" });
});

test("a dispute on a reseller order waiting for Retry is kept: Retry creates the reseller suspended and its plan subscription stops", async () => {
  const s = await resellerShop();
  const { planId, storePlanId } = await resellerPlan(s);
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId, interval: "P1M", instances: 1 });
  const licensed = await licensedApp(1);
  const w = world();
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await harness.db.update(plans).set({ kind: "license" }).where(eq(plans.id, planId));
  const completedEvent = { id: w.id("evt"), type: "checkout.session.completed", object: paid.sessionId };
  expect((await deliverTo(licensed.app, s, completedEvent)).status).toBe(200);
  expect(await orderRow(harness, order.id)).toMatchObject({ status: "mismatch" });
  const disputeEvent = { id: w.id("evt"), type: "charge.dispute.created", object: w.dispute(paid.first.chargeId) };
  expect((await deliverTo(licensed.app, s, disputeEvent)).status).toBe(200);
  expect(stripe.subscriptionUpdates.map((update) => [update.id, update.params])).toEqual([
    [paid.subscriptionId, { cancel_at_period_end: true }],
  ]);
  await harness.db.update(plans).set({ kind: "reseller" }).where(eq(plans.id, planId));
  const retried = await licensed.app.request(s.owner, "POST", `/v1/orders/${order.id}/retry`);
  expect([retried.status, retried.status < 300 ? "" : retried.text]).toEqual([200, ""]);
  const fulfilled = await orderRow(harness, order.id);
  expect(fulfilled).toMatchObject({ status: "paid" });
  expect(await resellerRow(fulfilled.soldResellerId)).toMatchObject({ status: "suspended" });
});

test("a dispute on a reseller plan stops its subscription whether it comes before or after the checkout is read", async () => {
  const s = await resellerShop();
  const { storePlanId } = await resellerPlan(s, { topology: "server" });
  const before = await newBuyer(harness, s, random);
  const early = await placeOrder(harness, s, before, { storePlanId, interval: "P1M", instances: 1 });
  const w = world();
  const earlyPaid = await w.paySubscription(harness, early, harness.clock.now());
  w.dispute(earlyPaid.first.chargeId);
  await completed(s, w, earlyPaid.sessionId);
  const late = await buyPlan(s, storePlanId);
  const disputed = await deliver(harness, stripe, s.connectionId, {
    id: late.w.id("evt"),
    type: "charge.dispute.created",
    object: late.w.dispute(late.paid.first.chargeId),
  });
  expect(disputed.status).toBe(200);
  for (const order of [await orderRow(harness, early.id), late.order]) {
    expect(await resellerRow(order.soldResellerId)).toMatchObject({ status: "suspended" });
  }
  expect(stripe.subscriptionUpdates.map((update) => [update.id, update.params])).toEqual([
    [earlyPaid.subscriptionId, { cancel_at_period_end: true }],
    [late.paid.subscriptionId, { cancel_at_period_end: true }],
  ]);
});

test("a reseller admin invites a person by email and can revoke the invitation", async () => {
  const s = await resellerShop();
  const { order } = await buyPlan(s, (await resellerPlan(s)).storePlanId);
  const id = order.soldResellerId as string;
  const admin = resellerAdmin(s, id);
  const sent = await harness.request(admin, "POST", `/v1/resellers/${id}/invitations`, {
    email: "sales@partner.example",
    role: "reseller_sales",
  });
  expect([sent.status, sent.status < 300 ? "" : sent.text]).toEqual([201, ""]);
  expect(sent.json).toMatchObject({ email: "sales@partner.example", role: "reseller_sales", status: "pending" });
  const listed = await harness.request(admin, "GET", `/v1/resellers/${id}/invitations`);
  expect((listed.json as { data: { email: string }[] }).data.map((item) => item.email)).toContain(
    "sales@partner.example",
  );
  const revoked = await harness.request(
    admin,
    "DELETE",
    `/v1/resellers/${id}/invitations/${(sent.json as { id: string }).id}`,
  );
  expect(revoked.status).toBe(200);
});
