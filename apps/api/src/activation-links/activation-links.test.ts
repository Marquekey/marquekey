import { expect, test } from "bun:test";
import { activationLinks } from "@marquekey/db/activation-links";
import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { makeContact } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { createActivationRequest } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { runConcurrently, type TestResponse, useHarness } from "../infra/testing.ts";
import { newBuyer, openShop, type Shop } from "../stripe-events/testing/stripe-events.fixtures.ts";

const harness = useHarness("activation_links");
const fixtures = activationFixtures(harness);
const { licensed, now } = fixtures;
const random = seededRandom("activation_links");
const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const REDEEM = "/v1/instance/activation-links/redeem";

interface Created {
  id: string;
  licenseId: string;
  url: string;
  code: string;
  expiresAt: string;
}

let addresses = 0;

function nextIp() {
  addresses += 1;
  return `198.19.${Math.floor(addresses / 250) % 250}.${(addresses % 250) + 1}`;
}

async function createLink(setup: Licensed, role: "owner" | "support" = "owner") {
  const response = await harness.request(
    { ...setup.owner, role },
    "POST",
    `/v1/licenses/${setup.license.id}/activation-links`,
  );
  expect(response.status).toBe(201);
  return response.json as Created;
}

async function redeemRequest(setup: Licensed, instance: Instance, code: string, product = setup.scope.productId) {
  const { token } = await createActivationRequest({
    key: instanceKeyOf(instance),
    product,
    mode: "test",
    credential: { activationCode: code },
    epoch: 0,
    hostname: "build-02.internal",
    now: now(),
  });
  return token;
}

function redeemWith(token: string, ip = nextIp()) {
  return harness.request(null, "POST", REDEEM, { request: token }, { ip });
}

async function redeem(setup: Licensed, instance: Instance, code: string, ip?: string) {
  return redeemWith(await redeemRequest(setup, instance, code), ip);
}

async function linkRow(id: string) {
  const [row] = await harness.db.select().from(activationLinks).where(eq(activationLinks.id, id));
  if (!row) {
    throw new Error(`no activation link ${id}`);
  }
  return row;
}

function problemOf(response: TestResponse) {
  const { code, message, nextStep } = response.json as Record<string, unknown>;
  return { status: response.status, code, message, nextStep };
}

test("support creates a link shown once and the instance redeems its code through activate", async () => {
  const setup = await licensed();
  const created = await createLink(setup, "support");
  expect(created.code).toMatch(CODE);
  expect(created.url).toEndWith(`/a/${created.code}`);
  expect(created.expiresAt).toBe(new Date(harness.clock.now().getTime() + 15 * 60_000).toISOString());
  const stored = await linkRow(created.id);
  expect(JSON.stringify(stored)).not.toContain(created.code.replace("-", ""));
  expect(stored).toMatchObject({ createdByKind: "user", redeemedAt: null, activationId: null });
  const instance = await newInstance();
  const response = await redeem(setup, instance, ` ${created.code.toLowerCase()} `);
  expect(response.status).toBe(201);
  const body = response.json as { activationId: string; bundle: string };
  const verified = await verifyBundle(body.bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: now(),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect([verified.state.result, verified.license.sub]).toEqual(["valid", setup.license.id]);
  expect(await linkRow(created.id)).toMatchObject({
    redeemedAt: harness.clock.now(),
    activationId: body.activationId,
  });
  const redeemed = await eventsOf(harness, setup.scope.vendorId, "activation_link.redeemed");
  expect(redeemed.map((row) => row.data)).toEqual([
    { activationLinkId: created.id, licenseId: setup.license.id, activationId: body.activationId },
  ]);
  const made = await eventsOf(harness, setup.scope.vendorId, "activation_link.created");
  expect(made.map((row) => row.data)).toEqual([
    { activationLinkId: created.id, licenseId: setup.license.id, expiresAt: created.expiresAt },
  ]);
  expect((await eventsOf(harness, setup.scope.vendorId, "activation.created")).length).toBe(1);
});

test("a used, expired, unknown or foreign code all answer the same 422 activation_code_invalid", async () => {
  const setup = await licensed({ plan: { maxActivations: 5 } });
  const used = await createLink(setup);
  expect((await redeem(setup, await newInstance(), used.code)).status).toBe(201);
  const expired = await createLink(setup);
  const other = await licensed();
  const foreign = await createLink(other);
  harness.clock.advance(14 * 60_000);
  const fresh = await createLink(setup);
  harness.clock.advance(60_000);
  const answers = [
    await redeem(setup, await newInstance(), used.code),
    await redeem(setup, await newInstance(), expired.code),
    await redeem(setup, await newInstance(), "ZZZZ-ZZZZ"),
    await redeemWith(await redeemRequest(setup, await newInstance(), foreign.code)),
  ].map(problemOf);
  expect(answers[0]).toEqual({
    status: 422,
    code: "activation_code_invalid",
    message: expect.any(String),
    nextStep: expect.any(String),
  });
  expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  expect((await linkRow(expired.id)).redeemedAt).toBeNull();
  expect((await linkRow(foreign.id)).redeemedAt).toBeNull();
  expect((await redeem(setup, await newInstance(), fresh.code)).status).toBe(201);
});

test("a rejected redeem does not use the link and a wrong code never touches it", async () => {
  const setup = await licensed({ plan: { maxActivations: 1 } });
  const first = await newInstance();
  const link = await createLink(setup);
  expect((await redeem(setup, await newInstance(), "ABCD-EFGH")).status).toBe(422);
  expect((await redeem(setup, first, link.code)).status).toBe(201);
  const second = await createLink(setup);
  const refused = await redeem(setup, await newInstance(), second.code);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, "instance_limit_reached"]);
  expect((await linkRow(second.id)).redeemedAt).toBeNull();
  const again = await redeem(setup, first, second.code);
  expect(again.status).toBe(200);
  expect((await linkRow(second.id)).activationId).toBe((again.json as { activationId: string }).activationId);
});

test("concurrent redeems never pass maxActivations and a code activates exactly once", async () => {
  const setup = await licensed({ plan: { maxActivations: 3 } });
  const links = await Promise.all(Array.from({ length: 12 }, () => createLink(setup)));
  const tokens = await Promise.all(links.map(async (link) => redeemRequest(setup, await newInstance(), link.code)));
  const statuses = (await runConcurrently(12, (index) => redeemWith(tokens[index] ?? ""))).map((run) =>
    run.status === "fulfilled" ? run.value.status : 0,
  );
  expect(statuses.filter((status) => status === 201)).toHaveLength(3);
  expect(statuses.filter((status) => status === 409)).toHaveLength(9);
  const rows = await harness.db.select().from(activationLinks).where(eq(activationLinks.licenseId, setup.license.id));
  expect(rows.filter((row) => row.redeemedAt !== null)).toHaveLength(3);

  const roomy = await licensed({ plan: { maxActivations: 10 } });
  const shared = await createLink(roomy);
  const sharedTokens = await Promise.all(
    Array.from({ length: 6 }, async () => redeemRequest(roomy, await newInstance(), shared.code)),
  );
  const answers = (await runConcurrently(6, (index) => redeemWith(sharedTokens[index] ?? ""))).map((run) =>
    run.status === "fulfilled" ? run.value : null,
  );
  expect(answers.filter((answer) => answer?.status === 201)).toHaveLength(1);
  expect(
    answers.filter((answer) => (answer?.json as { code?: string } | undefined)?.code === "activation_code_invalid"),
  ).toHaveLength(5);
  expect(await fixtures.rowsOf(roomy)).toHaveLength(1);
}, 120_000);

test("an address that tries too many codes in an hour is limited", async () => {
  await harness.db.insert(instanceSettings).values({ key: "activationLinks.maxAttemptsPerIpPerHour", value: 5 });
  try {
    const setup = await licensed({ plan: { maxActivations: 5 } });
    const link = await createLink(setup);
    const ip = nextIp();
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await redeem(setup, await newInstance(), "ABCD-EFGH", ip)).status).toBe(422);
    }
    const limited = await redeem(setup, await newInstance(), link.code, ip);
    expect([limited.status, (limited.json as { code: string }).code]).toEqual([429, "activation_code_rate_limited"]);
    expect((await linkRow(link.id)).redeemedAt).toBeNull();
    expect((await redeem(setup, await newInstance(), link.code)).status).toBe(201);
  } finally {
    await harness.db
      .delete(instanceSettings)
      .where(eq(instanceSettings.key, "activationLinks.maxAttemptsPerIpPerHour"));
  }
});

test("a revoked license gets no link and a viewer cannot create one", async () => {
  const setup = await licensed();
  const viewer = await harness.request(
    { ...setup.owner, role: "viewer" },
    "POST",
    `/v1/licenses/${setup.license.id}/activation-links`,
  );
  expect(viewer.status).toBe(403);
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, setup.license.id));
  const revoked = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/activation-links`);
  expect([revoked.status, (revoked.json as { code: string }).code]).toEqual([409, "license_revoked"]);
});

async function shopWithLicense() {
  harness.deps.stripe = new FakeStripe();
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: true, deepLinkScheme: "acmeapp" })
    .where(and(eq(storeSettings.vendorId, s.vendorId), eq(storeSettings.productId, s.productId)));
  const who = await newBuyer(harness, s, random);
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, who.customerId));
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, s.planId));
  if (!customer || !plan) {
    throw new Error("no customer or plan");
  }
  const license = await makeLicense(s.ctx, {
    plan,
    customer,
    term: "fixed",
    contractEndsAt: addDays(harness.clock.now(), 365),
  });
  return { s, who, license, customer };
}

function portalCall(s: Shop, cookie: string, method: string, path: string) {
  return harness.request(null, method, `http://${s.host}${path}`, undefined, {
    headers: { origin: `http://${s.host}`, cookie },
    ip: nextIp(),
  });
}

test("a manager creates a link in the portal and its page shows the product, the plan and the deep link", async () => {
  const { s, who, license, customer } = await shopWithLicense();
  const created = await portalCall(s, who.cookie, "POST", `/v1/portal/licenses/${license.id}/activation-links`);
  expect(created.status).toBe(201);
  const link = created.json as Created;
  expect(link.url).toBe(`http://${s.host}/test/portal/a/${link.code}`);
  expect((await linkRow(link.id)).createdByKind).toBe("store_customer");
  const viewer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: viewer.email, portalRole: "viewer" });
  const refused = await portalCall(s, viewer.cookie, "POST", `/v1/portal/licenses/${license.id}/activation-links`);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([403, "portal_forbidden"]);
  const page = await portalCall(s, "", "GET", `/v1/portal/activation-links/${link.code.toLowerCase()}`);
  expect(page.status).toBe(200);
  const shown = page.json as { code: string; product: { slug: string }; planName: string; deepLink: string };
  expect(shown).toMatchObject({
    code: link.code,
    product: { slug: s.slug },
    planName: "Pro",
    expiresAt: link.expiresAt,
  });
  const deepLink = new URL(shown.deepLink);
  expect([deepLink.protocol, deepLink.host, deepLink.searchParams.get("code")]).toEqual([
    "acmeapp:",
    "activate",
    link.code,
  ]);
  expect(deepLink.searchParams.get("server")).toBeTruthy();
  expect(shown.deepLink).not.toContain("marquekey");
  const unknown = await portalCall(s, "", "GET", "/v1/portal/activation-links/ZZZZ-ZZZZ");
  expect([unknown.status, (unknown.json as { code: string }).code]).toEqual([422, "activation_code_invalid"]);
});

test("the page of a code never shows a link of another vendor and has no deep link without a safe scheme", async () => {
  const { s, who, license } = await shopWithLicense();
  const other = await shopWithLicense();
  const created = await portalCall(s, who.cookie, "POST", `/v1/portal/licenses/${license.id}/activation-links`);
  const link = created.json as Created;
  const foreign = await portalCall(other.s, "", "GET", `/v1/portal/activation-links/${link.code}`);
  expect([foreign.status, (foreign.json as { code: string }).code]).toEqual([422, "activation_code_invalid"]);
  await harness.db
    .update(storeSettings)
    .set({ deepLinkScheme: "javascript" })
    .where(eq(storeSettings.vendorId, s.vendorId));
  const page = await portalCall(s, "", "GET", `/v1/portal/activation-links/${link.code}`);
  expect((page.json as { deepLink: string | null }).deepLink).toBeNull();
});

async function instanceOrder(
  shop: Awaited<ReturnType<typeof shopWithLicense>>,
  storeCustomerId: string,
  overrides: { status?: "paid" | "pending"; instance?: string | null } = {},
) {
  const [connection] = await harness.db
    .select()
    .from(stripeConnections)
    .where(eq(stripeConnections.id, shop.s.connectionId));
  if (!connection) {
    throw new Error("no stripe connection");
  }
  const status = overrides.status ?? "paid";
  return makeOrder(shop.s.ctx, {
    customer: shop.customer,
    connection,
    storeCustomerId,
    licenseId: shop.license.id,
    status,
    paidAt: status === "paid" ? harness.clock.now() : null,
    terms: {
      request: {
        instance: overrides.instance === undefined ? INSTANCE : overrides.instance,
        targetLicenseId: null,
      },
    },
  });
}

const INSTANCE = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";

test("the buyer of a paid order placed from an instance creates its link even as a viewer, and nobody else does", async () => {
  const shop = await shopWithLicense();
  const { s, who, license, customer } = shop;
  const buyer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: buyer.email, portalRole: "viewer" });
  const order = await instanceOrder(shop, buyer.id);
  const path = `/v1/store/orders/${order.id}/activation-links`;

  const shown = await portalCall(s, buyer.cookie, "GET", `/v1/store/orders/${order.id}`);
  expect((shown.json as { instance: string | null }).instance).toBe(INSTANCE);
  const general = await portalCall(s, buyer.cookie, "POST", `/v1/portal/licenses/${license.id}/activation-links`);
  expect([general.status, (general.json as { code: string }).code]).toEqual([403, "portal_forbidden"]);

  const created = await portalCall(s, buyer.cookie, "POST", path);
  expect(created.status).toBe(201);
  const link = created.json as Created;
  expect(link.licenseId).toBe(license.id);
  expect(link.code).toMatch(CODE);
  const row = await linkRow(link.id);
  expect([row.createdByKind, row.createdBy]).toEqual(["store_customer", buyer.id]);

  const unknown = problemOf(await portalCall(s, buyer.cookie, "POST", "/v1/store/orders/ord_unknown/activation-links"));
  expect([unknown.status, unknown.code]).toEqual([404, "not_found"]);

  const colleague = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: colleague.email, portalRole: "viewer" });
  expect(problemOf(await portalCall(s, colleague.cookie, "POST", path))).toEqual(unknown);
  expect(problemOf(await portalCall(s, who.cookie, "POST", path))).toEqual(unknown);
  const stranger = await newBuyer(harness, s, random);
  expect(problemOf(await portalCall(s, stranger.cookie, "POST", path))).toEqual(unknown);
  const other = await shopWithLicense();
  expect(problemOf(await portalCall(other.s, buyer.cookie, "POST", path))).toEqual(
    problemOf(await portalCall(other.s, buyer.cookie, "POST", "/v1/store/orders/ord_unknown/activation-links")),
  );

  const managed = await portalCall(s, who.cookie, "POST", `/v1/portal/licenses/${license.id}/activation-links`);
  expect(managed.status).toBe(201);
});

test("an order that is not paid or was not placed from an instance gives no link to its buyer", async () => {
  const shop = await shopWithLicense();
  const { s, customer } = shop;
  const buyer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: buyer.email, portalRole: "viewer" });
  const pending = await instanceOrder(shop, buyer.id, { status: "pending" });
  const plain = await instanceOrder(shop, buyer.id, { instance: null });
  for (const order of [pending, plain]) {
    const refused = problemOf(
      await portalCall(s, buyer.cookie, "POST", `/v1/store/orders/${order.id}/activation-links`),
    );
    expect([refused.status, refused.code]).toEqual([404, "not_found"]);
  }
  await harness.db
    .update(storeSettings)
    .set({ portalEnabled: false })
    .where(and(eq(storeSettings.vendorId, s.vendorId), eq(storeSettings.productId, s.productId)));
  const paid = await instanceOrder(shop, buyer.id);
  const closed = problemOf(await portalCall(s, buyer.cookie, "POST", `/v1/store/orders/${paid.id}/activation-links`));
  expect([closed.status, closed.code]).toEqual([404, "portal_disabled"]);
});
