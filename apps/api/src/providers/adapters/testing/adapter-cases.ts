import { beforeEach, expect, test } from "bun:test";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { paymentProviders, providerEvents, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { makeProviderMapping } from "@marquekey/db/testing/providers.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { mailsOf } from "../../../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../../../infra/authz.registry.ts";
import { httpProviders } from "../../../infra/providers.ts";
import { ROUTE_MODULES } from "../../../infra/routes.registry.ts";
import { eventsOf, fixtureContextOf } from "../../../infra/testing/fixtures.ts";
import type { Harness } from "../../../infra/testing.ts";
import { purchaseToken } from "../../../provider-purchases/provider-purchases.service.ts";
import { withRoot } from "../../../trust/testing/trust.fixtures.ts";
import { sweepProviders } from "../../providers.sync.ts";
import type { Delivery, ProviderSandbox } from "./sandbox.ts";

const MARGIN_DAYS = 3;
const encoder = new TextEncoder();

export function adapterCases(harness: Harness, label: string, makeSandbox: (now: () => Date) => ProviderSandbox) {
  let sandbox: ProviderSandbox;
  let serial = 0;

  beforeEach(() => {
    sandbox = makeSandbox(() => harness.clock.now());
    harness.deps.providers = httpProviders(sandbox.outbound);
  });

  const email = () => {
    serial += 1;
    return `buyer${serial}.${label}@example.com`;
  };

  async function shop(options: { perpetual?: boolean } = {}) {
    const setup = await withRoot(harness, "test");
    const { owner, scope } = setup;
    const ctx = fixtureContextOf(harness, label, { ...scope });
    const apiKey = sandbox.addAccount("sandbox");
    const connected = await harness.request(owner, "POST", "/v1/providers", { kind: sandbox.kind, apiKey });
    expect(connected.status).toBe(201);
    const providerId = (connected.json as { id: string }).id;
    const [provider] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, providerId));
    if (!provider) {
      throw new Error("no provider");
    }
    const plan = await makePlan(ctx, { maxActivations: 5 });
    await makePlanEntitlement(ctx, { plan });
    const perpetual = options.perpetual ?? false;
    const externalRef = sandbox.product(perpetual);
    const mapping = await makeProviderMapping(ctx, {
      provider,
      plan,
      externalRef,
      interval: perpetual ? null : "P1M",
      perpetual,
      instances: 2,
    });
    const buy = (patch: { token?: string; quantity?: number; trialDays?: number } = {}) =>
      sandbox.buy({ externalRef, perpetual, email: email(), ...patch });
    return { ...setup, ctx, provider, plan, mapping, buy, apiKey, path: `/v1/providers/${providerId}` };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;

  const post = (s: Shop, delivery: Delivery, request = harness.request) =>
    request(null, "POST", `${s.path}/webhook`, undefined, {
      headers: delivery.headers,
      raw: encoder.encode(delivery.body),
    });

  async function deliver(s: Shop, deliveries: Delivery[]) {
    for (const delivery of deliveries) {
      const answer = await post(s, delivery);
      expect([delivery.type, answer.status, answer.json]).toEqual([delivery.type, 200, { received: true }]);
    }
  }

  const orderOf = async (s: Shop, purchaseRef: string) =>
    (
      await harness.db
        .select()
        .from(orders)
        .where(and(eq(orders.providerId, s.provider.id), eq(orders.externalPurchaseRef, purchaseRef)))
    )[0] ?? null;

  async function licenseOf(id: string | null | undefined) {
    const [row] = await harness.db
      .select()
      .from(licenses)
      .where(eq(licenses.id, id ?? ""));
    if (!row) {
      throw new Error(`no license ${id}`);
    }
    return row;
  }

  const licenseOfPurchase = async (s: Shop, purchaseRef: string) =>
    licenseOf((await orderOf(s, purchaseRef))?.licenseId);
  const licensesOf = (s: Shop) => harness.db.select().from(licenses).where(eq(licenses.vendorId, s.scope.vendorId));
  const ordersOf = (s: Shop) => harness.db.select().from(orders).where(eq(orders.providerId, s.provider.id));
  const eventRows = (s: Shop) =>
    harness.db.select().from(providerEvents).where(eq(providerEvents.providerId, s.provider.id));
  const noticesOf = (s: Shop, type: string) =>
    harness.db
      .select()
      .from(notificationEvents)
      .where(and(eq(notificationEvents.vendorId, s.scope.vendorId), eq(notificationEvents.type, type)));

  async function pendingOrder(s: Shop, values: { customerId: string; licenseId?: string }) {
    const at = harness.clock.now();
    serial += 1;
    const id = `ord_01J${String(serial).padStart(23, "0")}`;
    await harness.db.insert(orders).values({
      id,
      vendorId: s.scope.vendorId,
      productId: s.scope.productId,
      mode: s.scope.mode,
      kind: "subscription",
      customerId: values.customerId,
      licenseId: values.licenseId ?? null,
      providerId: s.provider.id,
      terms: { request: { instance: "jkt_x" }, checkout: { expiresAt: at.toISOString() } },
      amount: 0,
      currency: "usd",
      status: "pending",
      createdAt: at,
      updatedAt: at,
    });
    return id;
  }

  test(`${label}: connecting registers the webhook in the provider, keeps its secret sealed and disconnecting deletes it`, async () => {
    const s = await shop();
    const read = await harness.request(s.owner, "GET", s.path);
    expect(read.status).toBe(200);
    expect(sandbox.webhookSecret).not.toBe("");
    expect(JSON.stringify(read.json)).not.toContain(sandbox.webhookSecret);
    expect(JSON.stringify(read.json)).not.toContain(s.apiKey);
    expect(s.provider.webhookEndpointId).not.toBeNull();
    expect(s.provider.environment).toBe("sandbox");
    const removed = await harness.request(s.owner, "DELETE", s.path);
    expect(removed.status).toBeLessThan(300);
    const deletes = sandbox.requests.filter((request) => request.method === "DELETE");
    expect(deletes.map((request) => request.url.pathname.endsWith(s.provider.webhookEndpointId ?? "x"))).toEqual([
      true,
    ]);
  });

  test(`${label}: the first payment creates the customer, the order, the license and the key email`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await deliver(s, purchase.created());
    const order = await orderOf(s, purchase.purchaseRef);
    expect(order).toMatchObject({ status: "paid", kind: "subscription", amount: 2_900, currency: "usd" });
    const license = await licenseOf(order?.licenseId);
    expect(license).toMatchObject({ status: "active", term: "subscription", planId: s.plan.id });
    expect(license.contractEndsAt).toEqual(addDays(license.paidThroughAt as Date, MARGIN_DAYS));
    const [commercial] = await harness.db
      .select()
      .from(licenseCommercial)
      .where(eq(licenseCommercial.licenseId, license.id));
    expect(commercial).toMatchObject({ channel: "provider", providerId: s.provider.id });
    const [subscription] = await harness.db
      .select()
      .from(providerSubscriptions)
      .where(eq(providerSubscriptions.providerId, s.provider.id));
    expect(subscription).toMatchObject({
      licenseId: license.id,
      status: "active",
      externalSubscriptionId: purchase.subscriptionId,
    });
    expect(await ordersOf(s)).toHaveLength(1);
    expect(await licensesOf(s)).toHaveLength(1);
    expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
    const rows = await eventRows(s);
    expect(rows.filter((row) => row.amount !== null)).toMatchObject([{ amount: 2_900, currency: "usd" }]);
    expect(rows.every((row) => row.result === "applied" || row.result === "ignored")).toBe(true);
    expect(new Set(rows.flatMap((row) => (row.purchaseRef ? [row.purchaseRef] : [])))).toEqual(
      new Set([purchase.purchaseRef]),
    );
  });

  test(`${label}: the events of one purchase in parallel and in reverse order create one order, one license and one email`, async () => {
    const s = await shop();
    const purchase = s.buy();
    const answers = await Promise.all(
      purchase
        .created()
        .reverse()
        .map((delivery) => post(s, delivery)),
    );
    expect(answers.map((answer) => answer.status).every((status) => status === 200)).toBe(true);
    expect(await ordersOf(s)).toHaveLength(1);
    expect(await licensesOf(s)).toHaveLength(1);
    expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  });

  test(`${label}: a valid token renews the same license and key`, async () => {
    const s = await shop();
    const customer = await makeCustomer(s.ctx);
    const license = await makeLicense(s.ctx, { plan: s.plan, customer });
    const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
    const purchase = s.buy({ token: purchaseToken(harness.deps.config, orderId) });
    await deliver(s, purchase.created());
    expect(await ordersOf(s)).toMatchObject([
      { id: orderId, status: "paid", licenseId: license.id, externalPurchaseRef: purchase.purchaseRef },
    ]);
    expect(await licensesOf(s)).toHaveLength(1);
    const [commercial] = await harness.db
      .select()
      .from(licenseCommercial)
      .where(eq(licenseCommercial.licenseId, license.id));
    expect(commercial).toMatchObject({ channel: "provider", providerId: s.provider.id });
  });

  test(`${label}: a lost webhook of a token renewal read by the sweep first still renews the same license`, async () => {
    const s = await shop();
    const customer = await makeCustomer(s.ctx);
    const license = await makeLicense(s.ctx, { plan: s.plan, customer });
    const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
    const purchase = s.buy({ token: purchaseToken(harness.deps.config, orderId) });
    await sweepProviders(harness.deps);
    await deliver(s, purchase.created());
    await sweepProviders(harness.deps);
    expect(await ordersOf(s)).toMatchObject([
      { id: orderId, status: "paid", licenseId: license.id, externalPurchaseRef: purchase.purchaseRef },
    ]);
    expect((await licensesOf(s)).map((row) => row.id)).toEqual([license.id]);
    expect((await eventRows(s)).filter((row) => row.result === "pending_purchase")).toEqual([]);
  });

  test(`${label}: a lost purchase without token is issued by the sweep at the latest once the token orders leave the retry window`, async () => {
    const s = await shop();
    const customer = await makeCustomer(s.ctx);
    const license = await makeLicense(s.ctx, { plan: s.plan, customer });
    await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
    const purchase = s.buy();
    await sweepProviders(harness.deps);
    harness.clock.advance((72 + 1) * 3_600_000);
    await sweepProviders(harness.deps);
    const issued = await licenseOfPurchase(s, purchase.purchaseRef);
    expect(issued.id).not.toBe(license.id);
    expect(await licensesOf(s)).toHaveLength(2);
    expect((await eventRows(s)).filter((row) => row.result === "pending_purchase")).toEqual([]);
  });

  test(`${label}: a raw license or a forged token never touch that license and create a new one`, async () => {
    const s = await shop();
    const customer = await makeCustomer(s.ctx);
    const license = await makeLicense(s.ctx, { plan: s.plan, customer });
    const orderId = await pendingOrder(s, { customerId: customer.id, licenseId: license.id });
    const forged = s.buy({ token: `${orderId}.forged` });
    await deliver(s, forged.created());
    const raw = s.buy({ token: license.id });
    await deliver(s, raw.created());
    expect((await licenseOfPurchase(s, forged.purchaseRef)).id).not.toBe(license.id);
    expect((await licenseOfPurchase(s, raw.purchaseRef)).id).not.toBe(license.id);
    expect(await harness.db.select().from(orders).where(eq(orders.id, orderId))).toMatchObject([{ status: "pending" }]);
  });

  test(`${label}: a lost webhook is issued once by the sweep and the late webhook adds nothing`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await sweepProviders(harness.deps);
    await sweepProviders(harness.deps);
    expect(await licensesOf(s)).toHaveLength(1);
    expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("paid");
    await deliver(s, purchase.created());
    expect(await licensesOf(s)).toHaveLength(1);
    expect(await mailsOf(harness, s.scope.vendorId)).toHaveLength(2);
  });

  test(`${label}: a refund before the purchase leaves a perpetual born suspended`, async () => {
    const s = await shop({ perpetual: true });
    const purchase = s.buy();
    const refund = purchase.refunded(true);
    purchase.hide();
    await deliver(s, refund);
    expect((await eventRows(s)).map((row) => row.result)).toContain("pending_purchase");
    expect(await ordersOf(s)).toEqual([]);
    purchase.show();
    await sweepProviders(harness.deps);
    const order = await orderOf(s, purchase.purchaseRef);
    expect(order?.status).toBe("refunded");
    expect(await licenseOf(order?.licenseId)).toMatchObject({ status: "suspended", suspensionReason: "refund" });
    expect(await mailsOf(harness, s.scope.vendorId)).toEqual([]);
  });

  test(`${label}: a refund before the purchase of a subscription issues the license and records the refund`, async () => {
    const s = await shop();
    const purchase = s.buy();
    const created = purchase.created();
    await deliver(s, purchase.refunded(true));
    await deliver(s, created);
    const license = await licenseOfPurchase(s, purchase.purchaseRef);
    expect(license.status).toBe("active");
    expect(await noticesOf(s, "payment.refunded")).toHaveLength(1);
    expect(await licensesOf(s)).toHaveLength(1);
  });

  test(`${label}: a repeated delivery is deduplicated`, async () => {
    const s = await shop({ perpetual: true });
    const [delivery] = s.buy().created();
    if (!delivery) {
      throw new Error("no delivery");
    }
    await deliver(s, [delivery, delivery]);
    expect(await eventRows(s)).toHaveLength(1);
  });

  test(`${label}: repeated and out of order events end in the same state`, async () => {
    const s = await shop();
    const purchase = s.buy();
    const created = purchase.created();
    const canceled = purchase.canceled();
    await deliver(s, canceled);
    await deliver(s, created);
    await deliver(s, canceled);
    const [subscription] = await harness.db
      .select()
      .from(providerSubscriptions)
      .where(eq(providerSubscriptions.providerId, s.provider.id));
    expect(subscription?.cancelAtPeriodEnd).toBe(true);
    expect(await licensesOf(s)).toHaveLength(1);
    expect(await ordersOf(s)).toHaveLength(1);
  });

  test(`${label}: a bad signature, an old timestamp or another environment answer 400 and change nothing`, async () => {
    const s = await shop();
    const [delivery] = s.buy().created();
    if (!delivery) {
      throw new Error("no delivery");
    }
    const wrong = await post(s, sandbox.resign(delivery, { secret: "whsec_b3RoZXIgc2VjcmV0IG9mIGFub3RoZXIgc291cmNl" }));
    expect([wrong.status, (wrong.json as { code: string }).code]).toEqual([400, "invalid_webhook_signature"]);
    const tampered = await post(s, { ...delivery, body: delivery.body.replace("2900", "2901") });
    expect(tampered.status).toBe(400);
    if (sandbox.hasTimestamp) {
      const old = await post(s, sandbox.resign(delivery, { at: addDays(harness.clock.now(), -1) }));
      expect(old.status).toBe(400);
    }
    const other = sandbox.otherEnvironment(delivery);
    if (other) {
      expect((await post(s, other)).status).toBe(400);
    }
    expect(await eventRows(s)).toEqual([]);
    expect(await licensesOf(s)).toEqual([]);
    expect((await post(s, delivery)).status).toBe(200);
  });

  test(`${label}: the full refund of a perpetual suspends it and a later payment does not resume it`, async () => {
    const s = await shop({ perpetual: true });
    const purchase = s.buy();
    const created = purchase.created();
    await deliver(s, created);
    expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({ term: "perpetual", contractEndsAt: null });
    await deliver(s, purchase.refunded(true));
    expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
      status: "suspended",
      suspensionReason: "refund",
    });
    expect((await orderOf(s, purchase.purchaseRef))?.status).toBe("refunded");
    await deliver(s, [sandbox.resign(created.at(-1) as Delivery, {})]);
    expect((await licenseOfPurchase(s, purchase.purchaseRef)).status).toBe("suspended");
    expect(await noticesOf(s, "payment.refunded")).toHaveLength(1);
  });

  test(`${label}: the refund of a subscription only records and warns`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await deliver(s, purchase.created());
    await deliver(s, purchase.refunded(true));
    expect((await licenseOfPurchase(s, purchase.purchaseRef)).status).toBe("active");
    expect(await noticesOf(s, "payment.refunded")).toHaveLength(1);
  });

  test(`${label}: a dispute suspends the license and cancels the subscription at the end of the period`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await deliver(s, purchase.created());
    const disputed = purchase.disputed();
    if (disputed === null) {
      expect((await licenseOfPurchase(s, purchase.purchaseRef)).status).toBe("active");
      return;
    }
    await deliver(s, disputed);
    const synced = await harness.request(s.owner, "POST", `${s.path}/sync`);
    expect(synced.status).toBe(200);
    expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
      status: "suspended",
      suspensionReason: "dispute",
    });
    expect(sandbox.canceledSubscriptions).toEqual([purchase.subscriptionId as string]);
    expect(await noticesOf(s, "payment.disputed")).toHaveLength(1);
  });

  test(`${label}: a renewal moves the dates once and records its amount`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await deliver(s, purchase.created());
    const before = await licenseOfPurchase(s, purchase.purchaseRef);
    harness.clock.advance(60_000);
    await deliver(s, purchase.renewed());
    const after = await licenseOfPurchase(s, purchase.purchaseRef);
    expect(after.paidThroughAt?.getTime()).toBeGreaterThan(before.paidThroughAt?.getTime() ?? 0);
    expect(after.contractEndsAt).toEqual(addDays(after.paidThroughAt as Date, MARGIN_DAYS));
    expect(await eventsOf(harness, s.scope.vendorId, "license.renewed")).toHaveLength(1);
    expect((await eventRows(s)).filter((row) => row.amount !== null)).toHaveLength(2);
  });

  test(`${label}: a trial of the provider ends the contract with the trial and the first payment extends it`, async () => {
    const s = await shop();
    const purchase = s.buy({ trialDays: 14 });
    await deliver(s, purchase.created());
    const trialEnd = addDays(harness.clock.now(), 14);
    expect(await licenseOfPurchase(s, purchase.purchaseRef)).toMatchObject({
      status: "active",
      contractEndsAt: trialEnd,
    });
    harness.clock.advance(60_000);
    await deliver(s, purchase.renewed());
    const renewed = await licenseOfPurchase(s, purchase.purchaseRef);
    expect(renewed.contractEndsAt?.getTime()).toBeGreaterThan(trialEnd.getTime());
  });

  test(`${label}: a disabled mapping is mismatch with its notice and Retry after fixing it applies once`, async () => {
    const s = await shop();
    await harness.db.update(providerMappings).set({ enabled: false }).where(eq(providerMappings.id, s.mapping.id));
    const purchase = s.buy();
    const [first, ...rest] = purchase.created();
    if (!first) {
      throw new Error("no delivery");
    }
    await deliver(s, [first]);
    const [row] = await eventRows(s);
    expect(row).toMatchObject({ result: "mismatch" });
    expect(await noticesOf(s, "provider.event_mismatch")).toMatchObject([{ data: { reason: "mapping_disabled" } }]);
    await harness.db.update(providerMappings).set({ enabled: true }).where(eq(providerMappings.id, s.mapping.id));
    const path = `${s.path}/events/${row?.id}/retry`;
    const answers = await Promise.all([harness.request(s.owner, "POST", path), harness.request(s.owner, "POST", path)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    await deliver(s, rest);
    expect(await licensesOf(s)).toHaveLength(1);
    expect(await ordersOf(s)).toHaveLength(1);
  });

  test(`${label}: without the license a payment on an existing mapping issues and creating a source is 403`, async () => {
    const s = await shop();
    const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
      ...harness.apiDeps,
      providers: httpProviders(sandbox.outbound),
      marquekeyPublicKeys: ["unused"],
    });
    const purchase = s.buy();
    for (const delivery of purchase.created()) {
      expect((await post(s, delivery, locked.request)).status).toBe(200);
    }
    expect(await licensesOf(s)).toHaveLength(1);
    const created = await locked.request(s.owner, "POST", "/v1/providers", {
      kind: sandbox.kind,
      apiKey: sandbox.addAccount("sandbox"),
    });
    expect([created.status, (created.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
  });

  test(`${label}: the portal link of a license comes from the customer portal of the provider`, async () => {
    const s = await shop();
    const purchase = s.buy();
    await deliver(s, purchase.created());
    const [subscription] = await harness.db
      .select()
      .from(providerSubscriptions)
      .where(eq(providerSubscriptions.providerId, s.provider.id));
    const client = httpProviders(sandbox.outbound).client(sandbox.kind, sandbox.addAccount("sandbox"));
    const url = await client.customerPortalUrl({
      customerId: subscription?.externalCustomerId ?? "",
      subscriptionId: subscription?.externalSubscriptionId ?? "",
    });
    expect(url).toStartWith("https://");
  });
}
