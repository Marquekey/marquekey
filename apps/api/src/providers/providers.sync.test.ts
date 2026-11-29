import { beforeEach, expect, test } from "bun:test";
import { licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { plans } from "@marquekey/db/plans";
import { paymentProviders, providerEvents, providerSubscriptions } from "@marquekey/db/providers";
import { vendorSettings } from "@marquekey/db/settings";
import { testDataPurges } from "@marquekey/db/test-data";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeProviderMapping } from "@marquekey/db/testing/providers.factory";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { ProviderApiError } from "../infra/providers.ts";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { runTestDataPurges } from "../test-data/test-data.service.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { FakeProviderWorld, type FakePurchase } from "./providers.fake.ts";
import { sweepProviders } from "./providers.sync.ts";

const harness = useHarness("providers_sync");
const SECRET = "whsec_providers_sync";
const PURGE_RUNS = 20;
let fake: FakeProviderWorld;
let serial = 0;

beforeEach(() => {
  fake = new FakeProviderWorld();
  harness.deps.providers = fake;
});

const next = (label: string) => {
  serial += 1;
  return `${label}_${String(serial).padStart(6, "0")}`;
};

async function shop() {
  const setup = await withRoot(harness);
  const { owner, scope } = setup;
  const ctx = fixtureContextOf(harness, "providers_sync", { ...scope });
  const apiKey = next("sw_key");
  fake.addAccount(apiKey, { label: "Acme Inc", environment: "sandbox" });
  const connected = await harness.request(owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey,
    webhookSecret: SECRET,
  });
  const providerId = (connected.json as { id: string }).id;
  const [provider] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, providerId));
  if (!provider) {
    throw new Error("no provider");
  }
  const plan = await makePlan(ctx, { maxActivations: 5 });
  await makePlanEntitlement(ctx, { plan });
  const externalRef = next("pri");
  await makeProviderMapping(ctx, { provider, plan, externalRef, interval: "P1M" });
  return { ...setup, ctx, provider, plan, externalRef, path: `/v1/providers/${providerId}` };
}

type Shop = Awaited<ReturnType<typeof shop>>;

function purchaseOf(s: Shop, patch: Partial<FakePurchase> = {}): FakePurchase {
  const at = harness.clock.now();
  const purchaseRef = next("sub");
  return fake.put({
    purchaseRef,
    externalRef: s.externalRef,
    quantity: 1,
    isPaid: true,
    purchasedAt: at,
    buyer: { email: `${purchaseRef}@example.com`, name: null },
    amount: 2_900,
    currency: "usd",
    refundedAmount: 0,
    isFullyRefunded: false,
    isDisputed: false,
    token: undefined,
    subscription: {
      id: purchaseRef,
      customerId: `ctm_${purchaseRef}`,
      status: "active",
      periodEnd: addDays(at, 30),
      cancelAtPeriodEnd: false,
    },
    ...patch,
  });
}

function post(s: Shop, purchase: { purchaseRef: string }, type = "transaction.completed") {
  const event = { id: next("evt"), type, object: { kind: "transaction", id: purchase.purchaseRef } };
  const signed = fake.signed(SECRET, event, harness.clock.now());
  return harness.request(null, "POST", `${s.path}/webhook`, event, { headers: signed.headers });
}

const licensesOf = (s: Shop) => harness.db.select().from(licenses).where(eq(licenses.vendorId, s.scope.vendorId));
const eventRows = (s: Shop) =>
  harness.db.select().from(providerEvents).where(eq(providerEvents.providerId, s.provider.id));

async function sourceOf(s: Shop) {
  const [row] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, s.provider.id));
  return row;
}

test("the sweep issues what a lost webhook left behind, once, and the late webhook adds nothing", async () => {
  const s = await shop();
  const purchase = purchaseOf(s);
  await sweepProviders(harness.deps);
  await sweepProviders(harness.deps);
  expect(await licensesOf(s)).toHaveLength(1);
  const rows = await eventRows(s);
  expect(rows).toMatchObject([{ type: "sweep", result: "applied", purchaseRef: purchase.purchaseRef, amount: 2_900 }]);
  expect((await sourceOf(s))?.lastSweptAt).toEqual(harness.clock.now());
  expect((await post(s, purchase)).status).toBe(200);
  expect(await licensesOf(s)).toHaveLength(1);
  expect((await eventRows(s)).filter((row) => row.amount !== null)).toHaveLength(1);
});

test("the sweep applies a lost renewal and leaves a row only for what changed", async () => {
  const s = await shop();
  const purchase = purchaseOf(s);
  await post(s, purchase);
  const live = purchase.subscription as NonNullable<FakePurchase["subscription"]>;
  const periodEnd = addDays(live.periodEnd as Date, 30);
  fake.change(purchase.purchaseRef, { subscription: { ...live, periodEnd } });
  await sweepProviders(harness.deps);
  harness.clock.advance(1_000);
  await sweepProviders(harness.deps);
  const [license] = await licensesOf(s);
  expect(license?.paidThroughAt).toEqual(periodEnd);
  expect((await eventRows(s)).filter((row) => row.type === "sweep")).toHaveLength(1);
});

test("the sweep leaves a purchase it cannot apply as mismatch once and an unmapped one as unmapped once", async () => {
  const s = await shop();
  const unmapped = purchaseOf(s, { externalRef: "pri_none" });
  await sweepProviders(harness.deps);
  harness.clock.advance(1_000);
  await sweepProviders(harness.deps);
  expect(await eventRows(s)).toMatchObject([{ result: "unmapped", purchaseRef: unmapped.purchaseRef }]);
  fake.purchases.delete(unmapped.purchaseRef);
  await harness.db.update(plans).set({ archivedAt: harness.clock.now() }).where(eq(plans.id, s.plan.id));
  const archived = purchaseOf(s);
  await sweepProviders(harness.deps);
  expect((await eventRows(s)).find((row) => row.purchaseRef === archived.purchaseRef)?.result).toBe("mismatch");
});

test("the window of the sweep is the setting of the vendor", async () => {
  const s = await shop();
  purchaseOf(s, { purchasedAt: addDays(harness.clock.now(), -4) });
  await sweepProviders(harness.deps);
  expect(await licensesOf(s)).toEqual([]);
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId: s.scope.vendorId, key: "providers.syncRetryWindowHours", value: 168 });
  await sweepProviders(harness.deps);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("Sync now runs the sweep of one source and a purchase that fails does not stop the others", async () => {
  const s = await shop();
  const broken = purchaseOf(s);
  const good = purchaseOf(s);
  fake.unreadable.add(broken.purchaseRef);
  const answer = await harness.request(s.owner, "POST", `${s.path}/sync`);
  expect(answer.status).toBe(200);
  expect(answer.json).toMatchObject({ read: 2, failed: 1 });
  const rows = await harness.db.select().from(orders).where(eq(orders.providerId, s.provider.id));
  expect(rows.map((row) => row.externalPurchaseRef)).toEqual([good.purchaseRef]);
  fake.unreadable.clear();
  await harness.request(s.owner, "POST", `${s.path}/sync`);
  expect(await licensesOf(s)).toHaveLength(2);
});

test("a key rejected in the sweep revokes the source and a passing failure keeps it active with its error", async () => {
  const s = await shop();
  fake.listRecentError = new Error("timeout");
  await sweepProviders(harness.deps);
  expect(await sourceOf(s)).toMatchObject({ status: "active", lastError: "timeout" });
  fake.listRecentError = new ProviderApiError(401, "unauthorized");
  await sweepProviders(harness.deps);
  expect(await sourceOf(s)).toMatchObject({ status: "revoked", lastError: "key_rejected" });
  expect(await eventsOf(harness, s.scope.vendorId, "provider.error")).toHaveLength(1);
  fake.listRecentError = null;
  const sync = await harness.request(s.owner, "POST", `${s.path}/sync`);
  expect(sync.status).toBe(200);
});

test("Sync now answers the failure of the provider and a key rejected is a problem of the credentials", async () => {
  const s = await shop();
  fake.listRecentError = new ProviderApiError(401, "unauthorized");
  const rejected = await harness.request(s.owner, "POST", `${s.path}/sync`);
  expect([rejected.status, (rejected.json as { code: string }).code]).toEqual([422, "provider_credentials_invalid"]);
  fake.listRecentError = new ProviderApiError(503, "down");
  expect((await harness.request(s.owner, "POST", `${s.path}/sync`)).status).toBe(503);
});

test("after clearing test data the sweep and late webhooks recreate nothing and a new purchase is issued", async () => {
  const s = await shop();
  const purchase = purchaseOf(s);
  await post(s, purchase);
  expect(await licensesOf(s)).toHaveLength(1);
  const lost = purchaseOf(s);
  harness.clock.advance(1_000);
  await harness.db.insert(testDataPurges).values({
    id: newId("tdp_", harness.clock.now()),
    vendorId: s.scope.vendorId,
    productId: null,
  });
  for (let run = 0; run < PURGE_RUNS; run += 1) {
    await runTestDataPurges(harness.deps);
  }
  expect(await licensesOf(s)).toEqual([]);
  expect(await eventRows(s)).toEqual([]);
  expect(
    await harness.db.select().from(providerSubscriptions).where(eq(providerSubscriptions.providerId, s.provider.id)),
  ).toEqual([]);
  expect((await sourceOf(s))?.purgedBefore).not.toBeNull();
  await sweepProviders(harness.deps);
  expect((await post(s, purchase)).status).toBe(200);
  expect((await post(s, lost)).status).toBe(200);
  expect(await licensesOf(s)).toEqual([]);
  harness.clock.advance(60_000);
  purchaseOf(s);
  await sweepProviders(harness.deps);
  expect(await licensesOf(s)).toHaveLength(1);
});

test("clearing the test data of one product leaves the purchases of the other products of the source", async () => {
  const s = await shop();
  const otherCtx = fixtureContextOf(harness, "providers_sync", { vendorId: s.scope.vendorId, mode: s.scope.mode });
  const otherProduct = await makeProduct(otherCtx);
  const otherPlan = await makePlan(otherCtx, { maxActivations: 5 });
  await makePlanEntitlement(otherCtx, { plan: otherPlan });
  const otherRef = next("pri");
  await makeProviderMapping(otherCtx, {
    provider: s.provider,
    plan: otherPlan,
    externalRef: otherRef,
    interval: "P1M",
  });
  const purged = purchaseOf(s);
  const kept = purchaseOf(s, { externalRef: otherRef });
  harness.clock.advance(1_000);
  await harness.db.insert(testDataPurges).values({
    id: newId("tdp_", harness.clock.now()),
    vendorId: s.scope.vendorId,
    productId: s.scope.productId,
  });
  for (let run = 0; run < PURGE_RUNS; run += 1) {
    await runTestDataPurges(harness.deps);
  }
  expect((await sourceOf(s))?.purgedBefore).toBeNull();
  await sweepProviders(harness.deps);
  const issued = await licensesOf(s);
  expect(issued.map((license) => license.productId)).toEqual([otherProduct.id]);
  const results = await eventRows(s);
  expect(results.filter((row) => row.result === "applied").map((row) => row.purchaseRef)).toEqual([kept.purchaseRef]);
  expect(results.map((row) => row.purchaseRef)).not.toContain(purged.purchaseRef);
});

test("the daily sweep warns only while something is unmapped", async () => {
  const s = await shop();
  await sweepProviders(harness.deps);
  const notices = () =>
    harness.db
      .select()
      .from(notificationEvents)
      .where(
        and(eq(notificationEvents.vendorId, s.scope.vendorId), eq(notificationEvents.type, "provider.events_unmapped")),
      );
  expect(await notices()).toEqual([]);
  purchaseOf(s, { externalRef: "pri_missing" });
  await sweepProviders(harness.deps);
  expect(await notices()).toHaveLength(1);
  harness.clock.advance(86_400_000);
  fake.purchases.clear();
  await sweepProviders(harness.deps);
  expect(await notices()).toHaveLength(2);
});
