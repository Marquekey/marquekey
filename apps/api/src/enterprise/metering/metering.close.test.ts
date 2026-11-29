import { afterEach, beforeEach, expect, test } from "bun:test";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { notificationEvents } from "@marquekey/db/notifications";
import { vendorSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { pgFailure } from "@marquekey/db/testing/pg-errors";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usageInvoiceItems, usagePeriods } from "@marquekey/db/usage";
import { and, asc, eq } from "drizzle-orm";
import type { FormParams, StripeInvoice, StripeSubscription } from "../../infra/stripe.ts";
import { eventsOf, fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { runConcurrently, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { outboxOf } from "../../notifications/test/notifications.lab.ts";
import { createStoreSession, storeHostOf } from "../../store-accounts/store-accounts.session.ts";
import { itemsOf } from "../../stripe-events/stripe-events.facts.ts";
import { runDueSyncs } from "../../stripe-events/stripe-events.sync.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  StripeWorld,
} from "../../stripe-events/testing/stripe-events.fixtures.ts";
import { newInstance, startTrial, trialRequest } from "../../trials/testing/trials.fixtures.ts";
import { openDuePeriods, tickUsagePeriods } from "../../usage/usage.jobs.ts";
import { billPeriod, claimPeriod, closeRenewalPeriods } from "./metering.close.ts";
import { closeClaimedPeriods, tasks } from "./metering.tasks.ts";

const harness = useHarness("metering_close");
const random = seededRandom("metering-close");
let stripe: FakeStripe;
let worlds = 0;
let events = 0;

let issuers: MarquekeyIssuer[] = [];

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(async () => {
  harness.deps.marquekeyPublicKeys = undefined;
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
});

async function lockMetering() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  harness.deps.marquekeyPublicKeys = [issuer.publicKey];
}

function unlockMetering() {
  harness.deps.marquekeyPublicKeys = undefined;
}

const at = (month: number, day: number, hour = 12) => new Date(Date.UTC(2026, month - 1, day, hour));
const HOUR_MS = 3_600_000;

type Item = StripeSubscription["items"]["data"][number];

async function setting(vendorId: string, key: string, value: number) {
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId, key, value })
    .onConflictDoUpdate({ target: [vendorSettings.vendorId, vendorSettings.key], set: { value } });
}

async function periodsOf(licenseId: string) {
  return harness.db
    .select()
    .from(usagePeriods)
    .where(eq(usagePeriods.licenseId, licenseId))
    .orderBy(asc(usagePeriods.startsAt));
}

async function chargesOf(periodId: string) {
  return harness.db
    .select()
    .from(usageInvoiceItems)
    .where(eq(usageInvoiceItems.usagePeriodId, periodId))
    .orderBy(asc(usageInvoiceItems.kind));
}

async function syncNow(stripeSubscriptionId: string) {
  await harness.db
    .update(subscriptions)
    .set({ syncRequestedAt: harness.clock.now() })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
  await runDueSyncs(harness.deps);
}

async function subscribed(options: { grace: number; meter?: Record<string, unknown>; paymentMethod?: string }) {
  harness.clock.set(at(1, 1, 0));
  const s = await openShop(harness, random);
  await setting(s.vendorId, "metering.lateReportGraceHours", options.grace);
  const meter = await makeUsageMeter(s.ctx, {
    key: "seats",
    labels: { en: "Seats", es: "Puestos" },
    unitAmount: 200,
    includedDefault: 10,
    createdAt: new Date("2025-12-01T00:00:00Z"),
    ...options.meter,
  });
  const who = await newBuyer(harness, s, random);
  const order = await placeOrder(harness, s, who, { storePlanId: s.preset, interval: "P1M", instances: 2 });
  const w = new StripeWorld(stripe, `mc${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const subscription = stripe.subscriptions.get(paid.subscriptionId) as StripeSubscription;
  subscription.customer = `cus_${w.id("c")}`;
  subscription.default_payment_method = options.paymentMethod ?? null;
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(delivered.status).toBe(200);
  await runDueSyncs(harness.deps);
  await openDuePeriods(harness.deps);
  await syncNow(paid.subscriptionId);
  const licenseId = (await orderRow(harness, order.id)).licenseId as string;
  return { s, w, who, paid, subscription, licenseId, meter, subscriptionId: paid.subscriptionId };
}

type World = Awaited<ReturnType<typeof subscribed>>;

async function observe(world: World, value: number) {
  const [open] = (await periodsOf(world.licenseId)).filter((period) => period.status === "open");
  await harness.db
    .update(usagePeriods)
    .set({
      overrideValue: value,
      overrideReason: "measured by the test",
      overageUnits: Math.max(0, value - (open?.included ?? 0) - (open?.prepaidQuantity ?? 0)),
    })
    .where(eq(usagePeriods.id, open?.id ?? ""));
  return open?.id as string;
}

function advanceStripe(world: World) {
  const [first] = world.subscription.items.data as [Item];
  const length = first.current_period_end - first.current_period_start;
  const start = first.current_period_end;
  for (const item of world.subscription.items.data) {
    item.current_period_start = start;
    item.current_period_end = start + length;
  }
  harness.clock.set(new Date((start + 60) * 1000));
  return stripe.draftRenewal(world.subscriptionId);
}

const invoiceCreated = (world: World, invoiceId: string, id = world.w.id("evt")) =>
  deliver(harness, stripe, world.s.connectionId, { id, type: "invoice.created", object: invoiceId });

async function closeAfterGrace(hours: number) {
  harness.clock.advance(hours * HOUR_MS + 2 * HOUR_MS);
  await tickUsagePeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
}

function linesOfPeriod(invoice: StripeInvoice | undefined, periodId: string) {
  return (invoice?.lines.data ?? []).filter((line) => line.metadata?.marquekey_usage_period === periodId);
}

const createdInvoices = () => stripe.invoiceCalls.filter((call) => call.operation === "create");

test("with grace 0 the overage and the prepaid adjustment go into the renewal draft, once per meter", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 17);
  const invoiceId = advanceStripe(world);
  const response = await invoiceCreated(world, invoiceId);
  expect(response.status).toBe(200);
  const [closing, next] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({
    id: closingId,
    status: "invoiced",
    billingPath: "renewal_draft",
    renewalInvoiceId: invoiceId,
  });
  expect(next).toMatchObject({ status: "open", prepaidQuantity: 7 });
  const draft = stripe.invoices.get(invoiceId);
  expect(draft?.status).toBe("draft");
  const lines = linesOfPeriod(draft, closingId);
  expect(lines.map((line) => [line.metadata?.marquekey_usage_kind, line.amount])).toEqual([
    ["renewal_draft", 1400],
    ["prepaid_adjustment", 1400],
  ]);
  const items = stripe.invoiceItems.filter((item) => item.invoice === invoiceId);
  expect(items[0]?.params).toMatchObject({
    customer: world.subscription.customer,
    invoice: invoiceId,
    amount: 1400,
    description: "Seats, 7 units over 10 included, 2026-01-01 to 2026-01-31",
    metadata: { marquekey_usage_period: closingId, marquekey_usage_kind: "renewal_draft" },
  });
  expect(items.map((item) => item.idempotencyKey)).toEqual([
    `${closingId}:renewal:renewal_draft:item`,
    `${closingId}:renewal:prepaid_adjustment:item`,
  ]);
  expect(createdInvoices()).toHaveLength(0);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.units, row.amount, row.stripeInvoiceId])).toEqual([
    ["prepaid_adjustment", 7, 1400, invoiceId],
    ["renewal_draft", 7, 1400, invoiceId],
  ]);
  const item = itemsOf(world.subscription).meters[0];
  expect(item).toMatchObject({ quantity: 7, price: { unit_amount: 200 } });
  const invoiced = await eventsOf(harness, world.s.vendorId, "usage.invoiced");
  expect(invoiced.map((event) => event.data)).toEqual([
    {
      periodId: closingId,
      meterId: world.meter.id,
      billingPath: "renewal_draft",
      stripeInvoiceId: invoiceId,
      amount: 2800,
      currency: "usd",
      units: 14,
    },
  ]);
  expect((await eventsOf(harness, world.s.vendorId, "usage.period_closed")).length).toBe(1);
  expect((await chargesOf(closingId)).every((row) => row.stripeConnectionId === world.s.connectionId)).toBe(true);
  const [connection] = await harness.db
    .select()
    .from(stripeConnections)
    .where(eq(stripeConnections.id, world.s.connectionId));
  const listed = await harness.request(world.s.owner, "GET", `/v1/usage/periods?license=${world.licenseId}`);
  const view = (listed.json as { data: { id: string; invoices: { stripeAccountId: string }[] }[] }).data.find(
    (entry) => entry.id === closingId,
  );
  const accountId = connection?.accountId ?? "";
  expect(view?.invoices.map((invoice) => invoice.stripeAccountId)).toEqual([accountId, accountId]);
  expect(stripe.keysSeen.every((key) => key.startsWith("rk_test_"))).toBe(true);
  const crossed = await pgFailure(
    harness.db.update(usageInvoiceItems).set({ mode: "live" }).where(eq(usageInvoiceItems.usagePeriodId, closingId)),
  );
  expect(crossed?.code).toBe("23503");
});

test("with grace 0 and no overage the draft gets nothing and the period closes invoiced", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 8);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  const [closing] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ id: closingId, status: "invoiced" });
  expect(linesOfPeriod(stripe.invoices.get(invoiceId), closingId)).toEqual([]);
  expect(await chargesOf(closingId)).toEqual([]);
  expect(await eventsOf(harness, world.s.vendorId, "usage.invoiced")).toEqual([]);
  expect(stripe.subscriptionItemCalls).toEqual([]);
});

test("a renewal already finalized when the close runs gets a separate invoice, once", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 15);
  const invoiceId = advanceStripe(world);
  const draft = stripe.invoices.get(invoiceId) as StripeInvoice;
  draft.status = "open";
  await invoiceCreated(world, invoiceId);
  await invoiceCreated(world, invoiceId);
  const [closing] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ status: "invoiced", billingPath: "separate_invoice" });
  expect(linesOfPeriod(draft, closingId)).toEqual([]);
  expect(createdInvoices()).toHaveLength(1);
  const separate = stripe.invoices.get(createdInvoices()[0]?.id ?? "");
  expect(separate?.status).toBe("open");
  expect(linesOfPeriod(separate, closingId).map((line) => line.amount)).toEqual([1000, 1000]);
  expect((await chargesOf(closingId)).map((row) => row.kind)).toEqual(["prepaid_adjustment", "separate_invoice"]);
});

test("invoice.created repeated and before or after customer.subscription.updated charges once", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 13);
  const invoiceId = advanceStripe(world);
  const early = await invoiceCreated(world, invoiceId);
  expect(early.status).toBe(200);
  expect(await periodsOf(world.licenseId)).toHaveLength(2);
  await syncNow(world.subscriptionId);
  await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "customer.subscription.updated",
    object: world.subscriptionId,
  });
  await runDueSyncs(harness.deps);
  await invoiceCreated(world, invoiceId);
  await invoiceCreated(world, invoiceId, "evt_repeated");
  await invoiceCreated(world, invoiceId, "evt_repeated");
  await closeAfterGrace(0);
  const periods = await periodsOf(world.licenseId);
  expect(periods.map((period) => period.status)).toEqual(["invoiced", "open"]);
  expect(periods.filter((period) => period.status === "open")).toHaveLength(1);
  expect(stripe.invoiceItems.filter((item) => item.metadata.marquekey_usage_kind === "renewal_draft")).toHaveLength(1);
  expect((await chargesOf(closingId)).filter((row) => row.kind === "renewal_draft")).toHaveLength(1);
  expect(createdInvoices()).toHaveLength(0);
});

test("with the default grace the renewal only opens the next period and the overage is billed apart after it", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  const closingId = await observe(world, 17);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  expect((await periodsOf(world.licenseId)).map((period) => period.status)).toEqual(["closing", "open"]);
  expect(stripe.invoiceItems).toEqual([]);
  await harness.db.update(usageMeters).set({ unitAmount: 500 }).where(eq(usageMeters.id, world.meter.id));
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "paid";
  harness.clock.advance(47 * HOUR_MS);
  await tickUsagePeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("closing");
  await closeAfterGrace(1);
  const [closing, next] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ status: "invoiced", billingPath: "separate_invoice" });
  expect(next?.prepaidQuantity).toBe(7);
  const [created] = createdInvoices();
  expect(created?.params).toEqual({
    customer: world.subscription.customer,
    currency: "usd",
    pending_invoice_items_behavior: "exclude",
    auto_advance: false,
    metadata: { marquekey_usage_period: closingId },
    default_payment_method: "pm_card_visa",
  });
  expect(created?.params.subscription).toBeUndefined();
  expect(created?.idempotencyKey).toBe(`${closingId}:invoice`);
  const separate = stripe.invoices.get(created?.id ?? "");
  expect(separate?.status).toBe("open");
  expect(stripe.autoAdvance.get(created?.id ?? "")).toBe(true);
  expect(linesOfPeriod(separate, closingId).map((line) => [line.metadata?.marquekey_usage_kind, line.amount])).toEqual([
    ["separate_invoice", 1400],
    ["prepaid_adjustment", 1400],
  ]);
  expect(stripe.invoiceCalls.map((call) => [call.operation, call.idempotencyKey])).toEqual([
    ["create", `${closingId}:invoice`],
    ["finalize", `${closingId}:finalize`],
    ["update", `${closingId}:auto_advance`],
  ]);
  expect(stripe.invoiceItems.map((item) => item.idempotencyKey)).toEqual([
    `${closingId}:separate_invoice:item`,
    `${closingId}:prepaid_adjustment:item`,
  ]);
  await closeAfterGrace(1);
  expect(createdInvoices()).toHaveLength(1);
  expect((await eventsOf(harness, world.s.vendorId, "usage.invoiced")).length).toBe(1);
});

test("a separate invoice without payment method is sent with the days to pay of the vendor", async () => {
  const world = await subscribed({ grace: 48 });
  await setting(world.s.vendorId, "metering.invoiceDaysUntilDue", 21);
  await observe(world, 12);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  expect(createdInvoices()[0]?.params).toMatchObject({ collection_method: "send_invoice", days_until_due: 21 });
});

test("an open dispute with grace 0 skips the renewal draft and bills apart at the tick", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 15);
  await harness.db
    .update(usagePeriods)
    .set({ disputedAt: harness.clock.now(), disputeMessage: "too many" })
    .where(eq(usagePeriods.id, closingId));
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("closing");
  expect(linesOfPeriod(stripe.invoices.get(invoiceId), closingId)).toEqual([]);
  await closeAfterGrace(0);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ status: "invoiced", billingPath: "separate_invoice" });
  expect(createdInvoices()).toHaveLength(1);
});

test("hold_on_dispute keeps the period out of the renewal and of the tick until the window ends", async () => {
  const world = await subscribed({ grace: 0, meter: { holdOnDispute: true } });
  await setting(world.s.vendorId, "metering.disputeHoldHours", 5);
  const closingId = await observe(world, 15);
  await harness.db
    .update(usagePeriods)
    .set({ disputedAt: harness.clock.now(), disputeMessage: "too many" })
    .where(eq(usagePeriods.id, closingId));
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  await closeAfterGrace(0);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("closing");
  await closeAfterGrace(3);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  expect(createdInvoices()).toHaveLength(1);
});

function holdInvoiceReads(invoiceId: string, deliveries: number) {
  const seen = { items: 0 };
  let reads = 0;
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const client = stripe.client.bind(stripe);
  harness.deps.stripe = Object.assign(Object.create(stripe) as FakeStripe, {
    client: (auth: Parameters<FakeStripe["client"]>[0]) => {
      const base = client(auth);
      return {
        ...base,
        retrieveInvoice: async (id: string) => {
          if (id === invoiceId && reads < deliveries) {
            reads += 1;
            if (reads === deliveries) {
              open();
            }
            await opened;
          }
          return base.retrieveInvoice(id);
        },
        createInvoiceItem: (params: FormParams, key: string) => {
          seen.items += 1;
          return base.createInvoiceItem(params, key);
        },
      };
    },
  });
  return seen;
}

async function raceInvoiceCreated(eventIdOf: (index: number) => string) {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 13);
  const invoiceId = advanceStripe(world);
  const seen = holdInvoiceReads(invoiceId, 2);
  const answers = await runConcurrently(2, (index) => invoiceCreated(world, invoiceId, eventIdOf(index)));
  harness.deps.stripe = stripe;
  expect(answers.map((answer) => answer.status === "fulfilled" && answer.value.status)).toEqual([200, 200]);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ status: "invoiced", billingPath: "renewal_draft" });
  expect((await periodsOf(world.licenseId)).map((period) => period.status)).toEqual(["invoiced", "open"]);
  const items = (await chargesOf(closingId)).map((row) => [row.kind, row.stripeInvoiceId, row.amount]);
  expect(items).toEqual([
    ["prepaid_adjustment", invoiceId, 600],
    ["renewal_draft", invoiceId, 600],
  ]);
  expect(stripe.invoiceItems.filter((item) => item.metadata.marquekey_usage_period === closingId)).toHaveLength(2);
  expect(seen.items).toBe(2);
  expect(createdInvoices()).toHaveLength(0);
  expect(await eventsOf(harness, world.s.vendorId, "usage.invoiced")).toHaveLength(1);
  const mails = (await outboxOf(harness, world.s.vendorId)).filter(({ mail }) =>
    mail.subject.includes("usage was invoiced"),
  );
  expect(mails).toHaveLength(1);
  expect(mails[0]?.mail.text).toContain("$12.00");
}

test("two deliveries of the same invoice.created at the same time leave one set of items", async () => {
  await raceInvoiceCreated(() => "evt_same_delivery");
});

test("two events for the same renewal invoice at the same time leave one set of items", async () => {
  await raceInvoiceCreated((index) => `evt_other_${index}`);
});

test("the tick and invoice.created at the same time charge the period once", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 16);
  const invoiceId = advanceStripe(world);
  await syncNow(world.subscriptionId);
  harness.clock.advance(2 * HOUR_MS);
  const settled = await runConcurrently(4, async (index) =>
    index % 2 === 0
      ? invoiceCreated(world, invoiceId, `evt_race_${index}`)
      : tickUsagePeriods(harness.deps).then(() => closeClaimedPeriods(harness.deps)),
  );
  expect(settled.every((result) => result.status === "fulfilled")).toBe(true);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  const charges = (await chargesOf(closingId)).filter((row) => row.kind !== "prepaid_adjustment");
  expect(charges).toHaveLength(1);
  const charged = stripe.invoiceItems.filter(
    (item) =>
      item.metadata.marquekey_usage_period === closingId && item.metadata.marquekey_usage_kind !== "prepaid_adjustment",
  );
  expect(charged).toHaveLength(1);
});

test("two workers claiming and billing the same period make one charge", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  harness.clock.advance(50 * HOUR_MS);
  const claims = await runConcurrently(4, () =>
    harness.db.transaction((tx) => claimPeriod(tx, closingId, "separate_invoice")),
  );
  expect(claims.filter((result) => result.status === "fulfilled" && result.value === true)).toHaveLength(1);
  const runs = await runConcurrently(4, () => billPeriod(harness.deps, closingId));
  expect(runs.every((result) => result.status === "fulfilled")).toBe(true);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  expect(createdInvoices()).toHaveLength(1);
  expect(stripe.invoiceItems.filter((item) => item.metadata.marquekey_usage_period === closingId)).toHaveLength(2);
  expect(await chargesOf(closingId)).toHaveLength(2);
  const again = await runConcurrently(2, () => closeRenewalPeriods(harness.deps, world.s.vendorId, [closingId]));
  expect(again.every((result) => result.status === "fulfilled")).toBe(true);
  expect(createdInvoices()).toHaveLength(1);
});

async function forgetCommit(periodId: string) {
  await harness.db.delete(usageInvoiceItems).where(eq(usageInvoiceItems.usagePeriodId, periodId));
  await harness.db.update(usagePeriods).set({ status: "billing", closedAt: null }).where(eq(usagePeriods.id, periodId));
}

test("a crash between Stripe and the commit retried after 25 hours adopts what Stripe has, with one item", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  expect(createdInvoices()).toHaveLength(1);
  await forgetCommit(closingId);
  stripe.forgetIdempotencyKeys();
  harness.clock.advance(25 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  expect(createdInvoices()).toHaveLength(1);
  expect(stripe.invoiceItems.filter((item) => item.metadata.marquekey_usage_period === closingId)).toHaveLength(2);
  const invoiceId = createdInvoices()[0]?.id as string;
  expect((await chargesOf(closingId)).map((row) => row.stripeInvoiceId)).toEqual([invoiceId, invoiceId]);
});

test("a crash after the items in the draft, retried with the renewal finalized, adopts its lines", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 14);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  await forgetCommit(closingId);
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "open";
  stripe.forgetIdempotencyKeys();
  harness.clock.advance(25 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ status: "invoiced", billingPath: "renewal_draft" });
  expect(createdInvoices()).toHaveLength(0);
  expect(stripe.invoiceItems).toHaveLength(2);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.stripeInvoiceId])).toEqual([
    ["prepaid_adjustment", invoiceId],
    ["renewal_draft", invoiceId],
  ]);
});

test("a crash after the items in the draft, retried with the renewal voided, bills apart instead of adopting it", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 14);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  await forgetCommit(closingId);
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "void";
  stripe.forgetIdempotencyKeys();
  harness.clock.advance(25 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ status: "invoiced", billingPath: "separate_invoice" });
  const [apart] = createdInvoices();
  const apartId = apart?.id ?? "";
  expect(createdInvoices()).toHaveLength(1);
  expect((await chargesOf(closingId)).map((row) => row.stripeInvoiceId)).toEqual([apartId, apartId]);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.units])).toEqual([
    ["prepaid_adjustment", 4],
    ["separate_invoice", 4],
  ]);
  expect(linesOfPeriod(stripe.invoices.get(apart?.id ?? ""), closingId)).toHaveLength(2);
});

test("adoption without usage.metering skips the lines of a voided renewal", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 14);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  await forgetCommit(closingId);
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "void";
  await lockMetering();
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("exported");
  expect(await chargesOf(closingId)).toEqual([]);
});

test("a separate invoice that crashed before its items, between items and finalize or after it ends with its lines", async () => {
  for (const crash of ["createInvoiceItem", "finalizeInvoice", "commit"] as const) {
    stripe = new FakeStripe();
    harness.deps.stripe = stripe;
    const world = await subscribed({ grace: 48 });
    const closingId = await observe(world, 14);
    advanceStripe(world);
    await syncNow(world.subscriptionId);
    if (crash !== "commit") {
      stripe.failing.set(crash, () => true);
    }
    await closeAfterGrace(48);
    if (crash === "commit") {
      await forgetCommit(closingId);
    } else {
      expect((await periodsOf(world.licenseId))[0]?.status).toBe("billing");
      stripe.failing.delete(crash);
    }
    stripe.forgetIdempotencyKeys();
    harness.clock.advance(25 * HOUR_MS);
    await closeClaimedPeriods(harness.deps);
    expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
    const live = [...stripe.invoices.values()].filter(
      (invoice) => invoice.metadata.marquekey_usage_period === closingId && invoice.status !== "void",
    );
    expect(live).toHaveLength(1);
    expect(live[0]?.status).toBe("open");
    expect(linesOfPeriod(live[0], closingId).map((line) => line.amount)).toEqual([800, 800]);
    expect(
      [...stripe.invoices.values()].filter((invoice) => invoice.amount_due === 0 && invoice.status === "open"),
    ).toEqual([]);
  }
});

test("a finalized usage invoice without lines is voided and another one is made", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  const client = stripe.client({ secretKey: "unused" });
  const stray = await client.createInvoice({ customer: "cus_x", metadata: { marquekey_usage_period: closingId } }, "x");
  (stripe.invoices.get(stray.id) as StripeInvoice).status = "open";
  await closeAfterGrace(48);
  expect(stripe.invoices.get(stray.id)?.status).toBe("void");
  const [, created] = createdInvoices();
  expect(created?.idempotencyKey).toBe(`${closingId}:invoice:1`);
  expect(linesOfPeriod(stripe.invoices.get(created?.id ?? ""), closingId)).toHaveLength(2);
});

test("a usage invoice paid without lines is left as it is and counts as a generation", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  const client = stripe.client({ secretKey: "unused" });
  const stray = await client.createInvoice({ customer: "cus_x", metadata: { marquekey_usage_period: closingId } }, "x");
  (stripe.invoices.get(stray.id) as StripeInvoice).status = "paid";
  await closeAfterGrace(48);
  expect(stripe.invoices.get(stray.id)?.status).toBe("paid");
  expect(stripe.invoiceCalls.filter((call) => call.operation === "void")).toEqual([]);
  const [, created] = createdInvoices();
  expect(created?.idempotencyKey).toBe(`${closingId}:invoice:1`);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "invoiced" });
});

test("Stripe failing keeps the period billing within the retry window, then it fails with a notice and retry bills once", async () => {
  const world = await subscribed({ grace: 48 });
  await setting(world.s.vendorId, "metering.retryWindowHours", 3);
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  stripe.failing.set("createInvoice", () => true);
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("billing");
  harness.clock.advance(2 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("failed");
  const failed = await eventsOf(harness, world.s.vendorId, "usage.invoice_failed");
  expect(failed.map((event) => event.data)).toEqual([
    {
      periodId: closingId,
      meterId: world.meter.id,
      billingPath: "separate_invoice",
      reason: "stripe_error",
      message: "Stripe is unavailable",
    },
  ]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, world.s.vendorId), eq(notificationEvents.type, "usage.invoice_failed")));
  expect(notices).toHaveLength(1);
  stripe.failing.delete("createInvoice");
  const retried = await harness.request(world.s.owner, "POST", `/v1/usage/periods/${closingId}/retry`, undefined, {
    headers: { "idempotency-key": `retry-${++events}` },
  });
  expect(retried.status).toBe(200);
  await tickUsagePeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  expect(createdInvoices()).toHaveLength(1);
  expect(await chargesOf(closingId)).toHaveLength(2);
});

test("retrying a failed period after the next one closed charges no adjustment and leaves the meter item alone", async () => {
  const world = await subscribed({ grace: 48 });
  await setting(world.s.vendorId, "metering.retryWindowHours", 3);
  const firstId = await observe(world, 17);
  const firstRenewal = advanceStripe(world);
  await invoiceCreated(world, firstRenewal);
  stripe.failing.set("createInvoice", () => true);
  await closeAfterGrace(48);
  harness.clock.advance(2 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId)).map((period) => period.status)).toEqual(["failed", "open"]);
  expect(itemsOf(world.subscription).meters[0]?.quantity).toBe(7);
  stripe.failing.delete("createInvoice");
  const secondId = await observe(world, 17);
  const secondRenewal = advanceStripe(world);
  await invoiceCreated(world, secondRenewal);
  await closeAfterGrace(48);
  const [, second, third] = await periodsOf(world.licenseId);
  expect(second).toMatchObject({ id: secondId, status: "invoiced" });
  expect(third?.status).toBe("open");
  const itemCalls = stripe.subscriptionItemCalls.length;
  const quantity = itemsOf(world.subscription).meters[0]?.quantity;
  const retried = await harness.request(world.s.owner, "POST", `/v1/usage/periods/${firstId}/retry`, undefined, {
    headers: { "idempotency-key": `retry-${++events}` },
  });
  expect(retried.status).toBe(200);
  await closeClaimedPeriods(harness.deps);
  const [first, , after] = await periodsOf(world.licenseId);
  expect(first).toMatchObject({ id: firstId, status: "invoiced" });
  expect((await chargesOf(firstId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
    ["separate_invoice", 7, 1400],
  ]);
  expect(stripe.subscriptionItemCalls).toHaveLength(itemCalls);
  expect(itemsOf(world.subscription).meters[0]?.quantity).toBe(quantity);
  expect(after?.prepaidQuantity).toBe(third?.prepaidQuantity);
});

async function retryFailed(world: World, periodId: string) {
  const retried = await harness.request(world.s.owner, "POST", `/v1/usage/periods/${periodId}/retry`, undefined, {
    headers: { "idempotency-key": `retry-${++events}` },
  });
  expect(retried.status).toBe(200);
  await closeClaimedPeriods(harness.deps);
}

async function forgetFailed(periodId: string) {
  await forgetCommit(periodId);
  await harness.db.update(usagePeriods).set({ status: "failed" }).where(eq(usagePeriods.id, periodId));
  stripe.forgetIdempotencyKeys();
}

const rowsOf = async (periodId: string) =>
  (await chargesOf(periodId)).map((row): (string | number)[] => [row.kind, row.units, row.amount]);

interface AdoptedAdjustmentCase {
  title: string;
  status: "open" | "paid" | "uncollectible";
  next: number;
  units: number;
  postPayment?: number;
  successor?: "none" | "skipped";
  paidBefore?: number;
  vendorCredit?: number;
  voidedByVendor?: boolean;
  unlicensed?: boolean;
}

const ADOPTED_ADJUSTMENT_CASES: readonly AdoptedAdjustmentCase[] = [
  { title: "on the open invoice", status: "open", next: 17, units: 7 },
  { title: "on the paid invoice", status: "paid", next: 17, units: 7, postPayment: 1400 },
  { title: "on the uncollectible invoice", status: "uncollectible", next: 12, units: 2 },
  { title: "whole without a next period", status: "open", next: 17, units: 7, successor: "none" },
  { title: "not at all after a skipped next period", status: "open", next: 17, units: 0, successor: "skipped" },
  {
    title: "past what is left to pay on a partly paid invoice",
    status: "open",
    next: 17,
    units: 7,
    paidBefore: 2000,
    postPayment: 600,
  },
  { title: "only up to what the vendor left creditable", status: "open", next: 17, units: 2, vendorCredit: 1000 },
  { title: "once, also when the vendor voids the note", status: "open", next: 17, units: 7, voidedByVendor: true },
  { title: "also without usage.metering", status: "open", next: 17, units: 7, unlicensed: true },
];

for (const entry of ADOPTED_ADJUSTMENT_CASES) {
  const { status, next, units, postPayment } = entry;
  test(`an adjustment adopted after the next period closed with ${next} is credited ${entry.title}`, async () => {
    const world = await subscribed({ grace: 48 });
    const firstId = await observe(world, 17);
    await invoiceCreated(world, advanceStripe(world));
    await closeAfterGrace(48);
    await forgetCommit(firstId);
    await harness.db.update(usagePeriods).set({ status: "failed" }).where(eq(usagePeriods.id, firstId));
    await harness.db.update(usagePeriods).set({ prepaidQuantity: 0 }).where(eq(usagePeriods.status, "open"));
    const secondId = await observe(world, next);
    await invoiceCreated(world, advanceStripe(world));
    await closeAfterGrace(48);
    expect(await rowsOf(secondId)).toEqual([["separate_invoice", next - 10, (next - 10) * 200]]);
    const later = (await periodsOf(world.licenseId)).slice(1).map((period) => period.id);
    if (entry.successor === "none") {
      for (const id of later) {
        await harness.db.delete(usageInvoiceItems).where(eq(usageInvoiceItems.usagePeriodId, id));
        await harness.db.delete(usagePeriods).where(eq(usagePeriods.id, id));
      }
    }
    if (entry.successor === "skipped") {
      await harness.db.update(usagePeriods).set({ status: "skipped" }).where(eq(usagePeriods.id, secondId));
    }
    const [created] = createdInvoices();
    const invoiceId = created?.id as string;
    const invoice = stripe.invoices.get(invoiceId) as StripeInvoice;
    invoice.status = status;
    if (entry.paidBefore !== undefined) {
      stripe.payInvoice(invoiceId, entry.paidBefore);
    }
    const adjustmentLine = linesOfPeriod(invoice, firstId).find(
      (line) => line.metadata?.marquekey_usage_kind === "prepaid_adjustment",
    );
    if (entry.vendorCredit !== undefined) {
      stripe.creditNotes.push({
        account: created?.account as string,
        id: "cn_vendor",
        status: "issued",
        amount: entry.vendorCredit,
        lines: { data: [{ invoice_line_item: adjustmentLine?.id as string, amount: entry.vendorCredit }] },
        metadata: {},
        invoice: invoiceId,
        params: {},
        idempotencyKey: "vendor",
      });
    }
    const retry = async () => {
      if (!entry.unlicensed) {
        await retryFailed(world, firstId);
        return;
      }
      await lockMetering();
      await harness.db.update(usagePeriods).set({ status: "billing" }).where(eq(usagePeriods.id, firstId));
      await closeClaimedPeriods(harness.deps);
    };
    const ours = () => stripe.creditNotes.filter((note) => note.metadata.marquekey_usage_period === firstId);
    await retry();
    const charged = [
      ["prepaid_adjustment", 7, 1400],
      ["separate_invoice", 7, 1400],
    ];
    const credited = units > 0 ? [["adjustment_credit", units, -units * 200], ...charged] : charged;
    expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: firstId, status: "invoiced" });
    expect(await rowsOf(firstId)).toEqual(credited);
    expect(ours().map((note) => [note.invoice, note.amount, note.params.credit_amount])).toEqual(
      units > 0 ? [[invoiceId, units * 200, postPayment]] : [],
    );
    if (entry.voidedByVendor) {
      for (const note of ours()) {
        note.status = "void";
      }
    }
    await forgetFailed(firstId);
    await retry();
    expect(await rowsOf(firstId)).toEqual(entry.voidedByVendor ? charged : credited);
    expect(ours()).toHaveLength(units > 0 ? 1 : 0);
  });
}

test("an adjustment adopted from a renewal still in draft after the next period closed is shrunk in the draft", async () => {
  const world = await subscribed({ grace: 0 });
  const firstId = await observe(world, 17);
  const firstRenewal = advanceStripe(world);
  await invoiceCreated(world, firstRenewal);
  await forgetCommit(firstId);
  await harness.db.update(usagePeriods).set({ status: "failed" }).where(eq(usagePeriods.id, firstId));
  await harness.db.update(usagePeriods).set({ prepaidQuantity: 0 }).where(eq(usagePeriods.status, "open"));
  const secondId = await observe(world, 17);
  await invoiceCreated(world, advanceStripe(world));
  expect((await chargesOf(secondId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
    ["renewal_draft", 7, 1400],
  ]);
  const retry = async () => {
    const retried = await harness.request(world.s.owner, "POST", `/v1/usage/periods/${firstId}/retry`, undefined, {
      headers: { "idempotency-key": `retry-${++events}` },
    });
    expect(retried.status).toBe(200);
    await closeClaimedPeriods(harness.deps);
  };
  await retry();
  const shrunk = [
    ["prepaid_adjustment", 0, 0],
    ["renewal_draft", 7, 1400],
  ];
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: firstId, status: "invoiced" });
  expect((await chargesOf(firstId)).map((row): (string | number)[] => [row.kind, row.units, row.amount])).toEqual(
    shrunk,
  );
  const draft = stripe.invoices.get(firstRenewal);
  expect(draft?.status).toBe("draft");
  expect(linesOfPeriod(draft, firstId).map((line) => [line.metadata?.marquekey_usage_kind, line.amount])).toEqual([
    ["renewal_draft", 1400],
    ["prepaid_adjustment", 0],
  ]);
  await forgetCommit(firstId);
  await harness.db.update(usagePeriods).set({ status: "failed" }).where(eq(usagePeriods.id, firstId));
  stripe.forgetIdempotencyKeys();
  await retry();
  expect((await chargesOf(firstId)).map((row): (string | number)[] => [row.kind, row.units, row.amount])).toEqual(
    shrunk,
  );
  expect(stripe.creditNotes).toHaveLength(0);
});

test("an adjustment shrunk in a draft that is finalized before the retry is not credited again", async () => {
  const world = await subscribed({ grace: 0 });
  const firstId = await observe(world, 17);
  const firstRenewal = advanceStripe(world);
  await invoiceCreated(world, firstRenewal);
  await forgetFailed(firstId);
  await harness.db.update(usagePeriods).set({ prepaidQuantity: 0 }).where(eq(usagePeriods.status, "open"));
  const secondId = await observe(world, 12);
  await invoiceCreated(world, advanceStripe(world));
  expect(await rowsOf(secondId)).toEqual([["renewal_draft", 2, 400]]);
  await retryFailed(world, firstId);
  const shrunk = [
    ["prepaid_adjustment", 5, 1000],
    ["renewal_draft", 7, 1400],
  ];
  expect(await rowsOf(firstId)).toEqual(shrunk);
  await forgetFailed(firstId);
  (stripe.invoices.get(firstRenewal) as StripeInvoice).status = "open";
  await retryFailed(world, firstId);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: firstId, status: "invoiced" });
  expect(await rowsOf(firstId)).toEqual(shrunk);
  expect(stripe.creditNotes).toHaveLength(0);
  const charged = [firstId, secondId].map((id) =>
    stripe.invoiceItems
      .filter((item) => item.metadata.marquekey_usage_period === id)
      .reduce((sum, i) => sum + i.amount, 0),
  );
  expect(charged).toEqual([2400, 400]);
});

test("a next period that starts billing before the commit makes the adjustment a credit instead of a lost raise", async () => {
  const world = await subscribed({ grace: 48 });
  const firstId = await observe(world, 17);
  await invoiceCreated(world, advanceStripe(world));
  const [, second] = await periodsOf(world.licenseId);
  const secondId = second?.id as string;
  expect(second?.prepaidQuantity).toBe(0);
  const client = stripe.client.bind(stripe);
  let raced = false;
  stripe.client = (auth) => {
    const inner = client(auth);
    return {
      ...inner,
      updateInvoice: async (...args) => {
        if (!raced) {
          raced = true;
          await harness.db
            .update(usagePeriods)
            .set({
              status: "billing",
              billingPath: "separate_invoice",
              overrideValue: 17,
              overrideReason: "measured by the test",
              overageUnits: 7,
            })
            .where(eq(usagePeriods.id, secondId));
        }
        return inner.updateInvoice(...args);
      },
    };
  };
  await closeAfterGrace(48);
  expect(raced).toBe(true);
  expect((await periodsOf(world.licenseId)).map((period) => period.status)).toEqual(["billing", "billing"]);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId)).map((period) => period.status)).toEqual(["invoiced", "invoiced"]);
  expect(await rowsOf(firstId)).toEqual([
    ["adjustment_credit", 7, -1400],
    ["prepaid_adjustment", 7, 1400],
    ["separate_invoice", 7, 1400],
  ]);
  expect(await rowsOf(secondId)).toEqual([["separate_invoice", 7, 1400]]);
  expect((await periodsOf(world.licenseId))[1]?.prepaidQuantity).toBe(0);
  expect(stripe.creditNotes.map((note) => note.amount)).toEqual([1400]);
});

test("a gap before the next period of the same subscription still adjusts its prepaid quantity", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 17);
  await invoiceCreated(world, advanceStripe(world));
  const [closing] = await periodsOf(world.licenseId);
  await harness.db
    .update(usagePeriods)
    .set({ endsAt: new Date((closing?.endsAt.getTime() ?? 0) - HOUR_MS) })
    .where(eq(usagePeriods.id, closingId));
  await closeAfterGrace(48);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
    ["prepaid_adjustment", 7, 1400],
    ["separate_invoice", 7, 1400],
  ]);
  expect((await periodsOf(world.licenseId))[1]?.prepaidQuantity).toBe(7);
});

test("a revoked connection fails the close with Reconnect Stripe, and retry after reconnecting bills once", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await harness.db
    .update(stripeConnections)
    .set({ status: "revoked" })
    .where(eq(stripeConnections.id, world.s.connectionId));
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("failed");
  expect((await eventsOf(harness, world.s.vendorId, "usage.invoice_failed"))[0]?.data).toMatchObject({
    reason: "stripe_connection",
  });
  expect(createdInvoices()).toHaveLength(0);
  await harness.db
    .update(stripeConnections)
    .set({ status: "active" })
    .where(eq(stripeConnections.id, world.s.connectionId));
  const retried = await harness.request(world.s.owner, "POST", `/v1/usage/periods/${closingId}/retry`, undefined, {
    headers: { "idempotency-key": `retry-${++events}` },
  });
  expect(retried.status).toBe(200);
  await tickUsagePeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("invoiced");
  expect(createdInvoices()).toHaveLength(1);
});

test("a disconnected connection closes the period as exported", async () => {
  const world = await subscribed({ grace: 48 });
  await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await harness.db
    .update(stripeConnections)
    .set({ status: "disconnected", disconnectedAt: harness.clock.now(), secretEnc: null, webhookSecretEnc: null })
    .where(eq(stripeConnections.id, world.s.connectionId));
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[0]?.status).toBe("exported");
  expect(createdInvoices()).toHaveLength(0);
});

async function cancel(world: World, input: { endedAt: number; reason: string | null }) {
  world.subscription.status = "canceled";
  world.subscription.ended_at = input.endedAt;
  world.subscription.cancellation_details = { reason: input.reason };
  const response = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "customer.subscription.deleted",
    object: world.subscriptionId,
  });
  expect(response.status).toBe(200);
  await runDueSyncs(harness.deps);
}

test("a subscription canceled at period end bills the last period apart as final, or skips it without bill_final_period", async () => {
  for (const billFinalPeriod of [true, false]) {
    const world = await subscribed({ grace: 48, meter: { billFinalPeriod } });
    const periodId = await observe(world, 14);
    const [item] = world.subscription.items.data as [Item];
    harness.clock.set(new Date(item.current_period_end * 1000 + 60_000));
    await cancel(world, { endedAt: item.current_period_end, reason: "cancellation_requested" });
    expect((await periodsOf(world.licenseId)).find((period) => period.id === periodId)?.status).toBe("open");
    await closeAfterGrace(48);
    const closed = (await periodsOf(world.licenseId)).find((period) => period.id === periodId);
    if (billFinalPeriod) {
      expect(closed).toMatchObject({ status: "invoiced", billingPath: "final" });
      const invoice = stripe.invoices.get(createdInvoices().at(-1)?.id ?? "");
      expect(
        linesOfPeriod(invoice, periodId).map((line) => [line.metadata?.marquekey_usage_kind, line.amount]),
      ).toEqual([["final", 800]]);
      expect(stripe.subscriptionItemCalls).toEqual([]);
    } else {
      expect(closed).toMatchObject({ status: "skipped" });
      expect(closed?.anomalies.map((anomaly) => anomaly.detail?.reason)).toEqual(["final_period_not_billed"]);
    }
  }
});

test("a subscription canceled at once, for non payment or after a dispute skips the open period", async () => {
  for (const scenario of ["immediate", "payment_failed", "dispute"] as const) {
    const world = await subscribed({ grace: 48 });
    const periodId = await observe(world, 14);
    const [item] = world.subscription.items.data as [Item];
    if (scenario === "dispute") {
      await harness.db
        .update(licenses)
        .set({ status: "suspended", suspensionReason: "dispute" })
        .where(eq(licenses.id, world.licenseId));
    }
    const endedAt = scenario === "immediate" ? item.current_period_start + 86_400 : item.current_period_end;
    harness.clock.set(new Date(endedAt * 1000 + 60_000));
    await cancel(world, {
      endedAt,
      reason: scenario === "payment_failed" ? "payment_failed" : "cancellation_requested",
    });
    const closed = (await periodsOf(world.licenseId)).find((period) => period.id === periodId);
    expect(closed?.status).toBe("skipped");
    expect(closed?.anomalies.map((anomaly) => anomaly.detail?.reason)).toEqual([
      { immediate: "canceled_immediately", payment_failed: "payment_failed", dispute: "dispute" }[scenario],
    ]);
    await closeAfterGrace(48);
    expect(createdInvoices()).toHaveLength(0);
  }
});

test("an unpaid, disputed or refunded usage invoice marks the period and leaves the license and the subscription active", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const invoiceId = createdInvoices()[0]?.id as string;
  const payment = { chargeId: world.w.id("ch"), intentId: world.w.id("pi") };
  stripe.charges.set(payment.chargeId, {
    id: payment.chargeId,
    amount: 1600,
    amount_refunded: 0,
    refunded: false,
    disputed: false,
    payment_intent: payment.intentId,
  });
  stripe.paymentIntents.set(payment.intentId, { id: payment.intentId, metadata: {}, latest_charge: payment.chargeId });
  stripe.invoicePayments.push({ invoice: invoiceId, paymentIntent: payment.intentId });
  const failed = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "invoice.payment_failed",
    object: invoiceId,
  });
  expect(failed.status).toBe(200);
  const disputeId = world.w.dispute(payment.chargeId);
  const disputed = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "charge.dispute.created",
    object: disputeId,
  });
  expect(disputed.status).toBe(200);
  world.w.refund(payment.chargeId, 600);
  const refunded = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "charge.refunded",
    object: payment.chargeId,
  });
  expect(refunded.status).toBe(200);
  await runDueSyncs(harness.deps);
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, world.licenseId));
  expect(license?.status).toBe("active");
  const [local] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, world.subscriptionId));
  expect(local).toMatchObject({ status: "active", lastPaymentError: null, cancelAtPeriodEnd: false });
  expect(world.subscription.cancel_at_period_end).toBe(false);
  const [period] = await periodsOf(world.licenseId);
  expect(period?.anomalies.map((anomaly) => anomaly.kind)).toEqual([
    "invoice_payment_failed",
    "invoice_disputed",
    "invoice_refunded",
  ]);
  const notices = await harness.db
    .select({ data: notificationEvents.data })
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, world.s.vendorId), eq(notificationEvents.type, "usage.invoice_unpaid")));
  expect(notices.map((notice) => notice.data.problem).sort()).toEqual(["disputed", "payment_failed", "refunded"]);
  expect(closingId).toBe(period?.id as string);
});

test("archive with force bills the open period apart at once and the meter ends archived", async () => {
  const world = await subscribed({ grace: 48, meter: { minQuantity: 0 } });
  const periodId = await observe(world, 14);
  harness.clock.advance(5 * 86_400_000);
  const archived = await harness.request(world.s.owner, "POST", `/v1/meters/${world.meter.id}/archive?force=true`);
  expect(archived.status).toBe(200);
  const [period] = await periodsOf(world.licenseId);
  expect(period).toMatchObject({ id: periodId, status: "invoiced", billingPath: "separate_invoice" });
  expect(createdInvoices()).toHaveLength(1);
  const [meter] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, world.meter.id));
  expect(meter?.status).toBe("archived");
  expect(
    (await eventsOf(harness, world.s.vendorId, "meter.archived")).map((event) => event.data.status).sort(),
  ).toEqual(["archived", "archiving"]);
});

test("a Stripe failure while archiving is retried by the close job until the meter item leaves the subscription", async () => {
  const world = await subscribed({ grace: 48, meter: { minQuantity: 0 } });
  await observe(world, 15);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  harness.clock.advance(50 * HOUR_MS);
  await tickUsagePeriods(harness.deps);
  await closeClaimedPeriods(harness.deps);
  const meterItems = () => itemsOf(stripe.subscriptions.get(world.subscriptionId) as StripeSubscription).meters;
  expect(meterItems()).toHaveLength(1);
  await syncNow(world.subscriptionId);
  await lockMetering();
  stripe.failing.set("subscriptionItems", () => true);
  const archived = await harness.request(world.s.owner, "POST", `/v1/meters/${world.meter.id}/archive`);
  expect(archived.status).toBe(200);
  expect(meterItems()).toHaveLength(1);
  const closeJob = tasks(harness.deps)["usage.periods.close"];
  await closeJob.run();
  expect(meterItems()).toHaveLength(1);
  stripe.failing.delete("subscriptionItems");
  harness.clock.advance(HOUR_MS);
  await closeJob.run();
  expect(meterItems()).toEqual([]);
  await syncNow(world.subscriptionId);
  const [row] = await harness.db
    .select({ meterItems: subscriptions.meterItems })
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, world.subscriptionId));
  expect(row?.meterItems).toEqual({});
});

test("archive without force waits in archiving until the last period is closed", async () => {
  const world = await subscribed({ grace: 48 });
  await observe(world, 14);
  const archived = await harness.request(world.s.owner, "POST", `/v1/meters/${world.meter.id}/archive`);
  expect(archived.json).toMatchObject({ status: "archiving" });
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const [closed] = await periodsOf(world.licenseId);
  expect(closed?.status).toBe("invoiced");
  const [meter] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, world.meter.id));
  expect(meter?.status).toBe("archived");
});

test("without usage.metering the period closes exported without calling Stripe and the open one bills again with the license", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  const closingId = await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await lockMetering();
  await closeAfterGrace(48);
  const [closing, open] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ id: closingId, status: "exported", overageUnits: 7 });
  expect(open?.status).toBe("open");
  expect(await chargesOf(closingId)).toEqual([]);
  expect(createdInvoices()).toHaveLength(0);
  expect(stripe.invoiceItems).toEqual([]);
  expect(stripe.subscriptionItemCalls).toEqual([]);
  expect((await eventsOf(harness, world.s.vendorId, "usage.period_closed")).map((event) => event.data.status)).toEqual([
    "exported",
  ]);
  expect(await eventsOf(harness, world.s.vendorId, "usage.invoiced")).toEqual([]);
  unlockMetering();
  const openId = await observe(world, 15);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "exported" });
  const [, billed] = await periodsOf(world.licenseId);
  expect(billed).toMatchObject({ id: openId, status: "invoiced" });
  expect(createdInvoices()).toHaveLength(1);
});

test("without usage.metering the renewal draft is left alone and the tick exports the period", async () => {
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 17);
  const invoiceId = advanceStripe(world);
  await lockMetering();
  await invoiceCreated(world, invoiceId);
  const [waiting] = await periodsOf(world.licenseId);
  expect(waiting).toMatchObject({ id: closingId, status: "closing" });
  expect(linesOfPeriod(stripe.invoices.get(invoiceId), closingId)).toEqual([]);
  await closeAfterGrace(0);
  const [closing] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ id: closingId, status: "exported" });
  expect(stripe.invoiceItems).toEqual([]);
  expect(createdInvoices()).toHaveLength(0);
  expect(stripe.subscriptionItemCalls).toEqual([]);
});

test("a period already claimed for billing when the license goes away closes exported", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  harness.clock.advance(50 * HOUR_MS);
  await tickUsagePeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "billing" });
  await lockMetering();
  expect(await closeClaimedPeriods(harness.deps)).toBe(0);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "exported" });
  expect(createdInvoices()).toHaveLength(0);
  expect(stripe.invoiceItems).toEqual([]);
});

test("without usage.metering archive with force exports the open period and archiving removes the item", async () => {
  const world = await subscribed({ grace: 48, meter: { minQuantity: 0 } });
  const periodId = await observe(world, 14);
  await lockMetering();
  const archived = await harness.request(world.s.owner, "POST", `/v1/meters/${world.meter.id}/archive?force=true`);
  expect(archived.status).toBe(200);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: periodId, status: "exported" });
  expect(createdInvoices()).toHaveLength(0);
  const [meter] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, world.meter.id));
  expect(meter?.status).toBe("archived");
});

async function paidRenewal(world: World) {
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "paid";
  await syncNow(world.subscriptionId);
  return invoiceId;
}

async function licenseRow(licenseId: string) {
  const [row] = await harness.db.select().from(licenses).where(eq(licenses.id, licenseId));
  return row as typeof licenses.$inferSelect;
}

async function reportSeats(world: World, input: { reportedAt: Date; seats: number; receivedAt?: Date }) {
  const license = await licenseRow(world.licenseId);
  const activation = await makeActivation(world.s.ctx, { license });
  await makeUsageReport(world.s.ctx, {
    activationId: activation.id,
    reportedAt: input.reportedAt,
    receivedAt: input.receivedAt ?? input.reportedAt,
    usage: { seats: input.seats },
  });
}

test("an immediate cancellation or a refund in the grace skips the running period and still bills the ended one", async () => {
  for (const scenario of ["immediate", "refund"] as const) {
    stripe = new FakeStripe();
    harness.deps.stripe = stripe;
    const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
    const endedId = await observe(world, 17);
    await paidRenewal(world);
    harness.clock.advance(5 * HOUR_MS);
    if (scenario === "refund") {
      await harness.db
        .update(licenses)
        .set({ status: "suspended", suspensionReason: "refund" })
        .where(eq(licenses.id, world.licenseId));
    }
    await cancel(world, {
      endedAt: Math.floor(harness.clock.now().getTime() / 1000),
      reason: "cancellation_requested",
    });
    const [ended, running] = await periodsOf(world.licenseId);
    expect(ended).toMatchObject({ id: endedId, status: "closing" });
    expect(running?.status).toBe("skipped");
    expect(running?.anomalies.map((anomaly) => anomaly.detail?.reason)).toEqual([
      scenario === "refund" ? "refund" : "canceled_immediately",
    ]);
    await closeAfterGrace(48);
    expect((await periodsOf(world.licenseId))[0]).toMatchObject({
      status: "invoiced",
      billingPath: "separate_invoice",
    });
    expect((await chargesOf(endedId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
      ["separate_invoice", 7, 1400],
    ]);
  }
});

test("without the renewal id an unpaid renewal still gives the quantity billed for the next period", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const secondId = await observe(world, 20);
  expect((await periodsOf(world.licenseId))[1]).toMatchObject({ id: secondId, prepaidQuantity: 7, overageUnits: 3 });
  const renewalId = advanceStripe(world);
  await syncNow(world.subscriptionId);
  expect(stripe.invoices.get(renewalId)?.status).toBe("draft");
  await closeAfterGrace(48);
  expect((await chargesOf(secondId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
    ["prepaid_adjustment", 3, 600],
    ["separate_invoice", 3, 600],
  ]);
  expect((await periodsOf(world.licenseId))[2]?.prepaidQuantity).toBe(10);
});

test("without the invoice that opens the next period the close waits instead of guessing the adjustment", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const secondId = await observe(world, 20);
  const renewalId = advanceStripe(world);
  await syncNow(world.subscriptionId);
  const renewal = stripe.invoices.get(renewalId) as StripeInvoice;
  stripe.invoices.delete(renewalId);
  const before = createdInvoices().length;
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[1]).toMatchObject({ id: secondId, status: "billing" });
  expect(createdInvoices()).toHaveLength(before);
  stripe.invoices.set(renewalId, renewal);
  await closeClaimedPeriods(harness.deps);
  expect((await chargesOf(secondId)).map((row) => [row.kind, row.amount])).toEqual([
    ["prepaid_adjustment", 600],
    ["separate_invoice", 600],
  ]);
});

test("a renewal finalized between the overage and the adjustment bills the adjustment apart and gives no units away", async () => {
  const world = await subscribed({ grace: 0, paymentMethod: "pm_card_visa" });
  const closingId = await observe(world, 17);
  const invoiceId = advanceStripe(world);
  let calls = 0;
  stripe.failing.set("createInvoiceItem", (id) => {
    if (id !== invoiceId) {
      return false;
    }
    calls += 1;
    if (calls < 2) {
      return false;
    }
    (stripe.invoices.get(invoiceId) as StripeInvoice).status = "open";
    return true;
  });
  await invoiceCreated(world, invoiceId);
  const [closing, next] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ id: closingId, status: "invoiced", billingPath: "renewal_draft" });
  expect(linesOfPeriod(stripe.invoices.get(invoiceId), closingId).map((line) => line.amount)).toEqual([1400]);
  const [apart] = createdInvoices();
  expect(
    linesOfPeriod(stripe.invoices.get(apart?.id ?? ""), closingId).map((line) => [
      line.metadata?.marquekey_usage_kind,
      line.amount,
    ]),
  ).toEqual([["prepaid_adjustment", 1400]]);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.stripeInvoiceId])).toEqual([
    ["prepaid_adjustment", apart?.id ?? ""],
    ["renewal_draft", invoiceId],
  ]);
  expect(next?.prepaidQuantity).toBe(7);
});

test("the adjustment that never reached Stripe does not raise the prepaid quantity of the next period", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  await forgetCommit(closingId);
  const adjustment = stripe.invoiceItems.find((item) => item.metadata.marquekey_usage_kind === "prepaid_adjustment");
  const invoice = stripe.invoices.get(adjustment?.invoice ?? "") as StripeInvoice;
  invoice.lines.data = invoice.lines.data.filter(
    (line) => line.metadata?.marquekey_usage_kind !== "prepaid_adjustment",
  );
  stripe.forgetIdempotencyKeys();
  await harness.db.update(usagePeriods).set({ prepaidQuantity: 0 }).where(eq(usagePeriods.status, "open"));
  await closeClaimedPeriods(harness.deps);
  expect((await chargesOf(closingId)).map((row) => row.kind)).toEqual(["separate_invoice"]);
  expect((await periodsOf(world.licenseId))[1]?.prepaidQuantity).toBe(0);
});

test("adoption keeps the units Stripe was charged for, not a new calculation", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  await forgetCommit(closingId);
  await harness.db
    .update(usagePeriods)
    .set({ overrideValue: 16, overageUnits: 6 })
    .where(eq(usagePeriods.id, closingId));
  stripe.forgetIdempotencyKeys();
  await closeClaimedPeriods(harness.deps);
  expect((await chargesOf(closingId)).map((row) => [row.kind, row.units, row.amount])).toEqual([
    ["prepaid_adjustment", 4, 800],
    ["separate_invoice", 4, 800],
  ]);
});

test("invoices with more lines than one page are read whole for adoption", async () => {
  stripe.linesPageSize = 1;
  const world = await subscribed({ grace: 0 });
  const closingId = await observe(world, 14);
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  await forgetCommit(closingId);
  (stripe.invoices.get(invoiceId) as StripeInvoice).status = "open";
  stripe.forgetIdempotencyKeys();
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ status: "invoiced", billingPath: "renewal_draft" });
  expect(createdInvoices()).toHaveLength(0);
  expect((await chargesOf(closingId)).map((row) => row.stripeInvoiceId)).toEqual([invoiceId, invoiceId]);
});

test("a period already in Stripe that loses usage.metering is adopted, not exported", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  await forgetCommit(closingId);
  await lockMetering();
  await closeClaimedPeriods(harness.deps);
  const [closing, next] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ id: closingId, status: "invoiced", billingPath: "separate_invoice" });
  expect((await chargesOf(closingId)).map((row) => row.kind)).toEqual(["prepaid_adjustment", "separate_invoice"]);
  expect(next?.prepaidQuantity).toBe(4);
  expect(createdInvoices()).toHaveLength(1);
});

test("a payment failure of an invoice that is not the one of the period is ignored", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const client = stripe.client({ secretKey: "unused" });
  const stray = await client.createInvoice({ customer: "cus_x", metadata: { marquekey_usage_period: closingId } }, "y");
  (stripe.invoices.get(stray.id) as StripeInvoice).status = "open";
  const response = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "invoice.payment_failed",
    object: stray.id,
  });
  expect(response.status).toBe(200);
  expect((await periodsOf(world.licenseId))[0]?.anomalies).toEqual([]);
});

test("with grace 0 the renewal draft is billed with the period recomputed from its reports", async () => {
  const world = await subscribed({ grace: 0 });
  await reportSeats(world, { reportedAt: at(1, 30, 23), seats: 17 });
  const invoiceId = advanceStripe(world);
  await invoiceCreated(world, invoiceId);
  const [closing] = await periodsOf(world.licenseId);
  expect(closing).toMatchObject({ status: "invoiced", observedMax: 17, overageUnits: 7 });
  expect(linesOfPeriod(stripe.invoices.get(invoiceId), closing?.id ?? "").map((line) => line.amount)).toEqual([
    1400, 1400,
  ]);
});

test("revoking the license skips its running period with the reason and still bills the ended one", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  const endedId = await observe(world, 17);
  await paidRenewal(world);
  const revoked = await harness.request(world.s.owner, "POST", `/v1/licenses/${world.licenseId}/revoke`);
  expect(revoked.status).toBe(200);
  await harness.db
    .update(licenses)
    .set({ updatedAt: new Date("2026-06-01T00:00:00Z") })
    .where(eq(licenses.id, world.licenseId));
  harness.clock.advance(HOUR_MS);
  await tickUsagePeriods(harness.deps);
  const [ended, running] = await periodsOf(world.licenseId);
  expect(ended).toMatchObject({ id: endedId, status: "closing" });
  expect(running).toMatchObject({ status: "skipped" });
  expect(running?.anomalies.map((anomaly) => anomaly.detail?.reason)).toEqual(["license_revoked"]);
  await closeAfterGrace(48);
  expect((await chargesOf(endedId)).map((row) => [row.kind, row.amount])).toEqual([["separate_invoice", 1400]]);
});

test("a meter created in the middle of a subscription never bills the usage before its creation", async () => {
  const world = await subscribed({ grace: 48, meter: { createdAt: at(1, 15, 0) } });
  await reportSeats(world, { reportedAt: at(1, 10), seats: 25 });
  await reportSeats(world, { reportedAt: at(1, 20), seats: 13 });
  const [first] = await periodsOf(world.licenseId);
  expect(first?.startsAt).toEqual(at(1, 15, 0));
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const [closed] = await periodsOf(world.licenseId);
  expect(closed).toMatchObject({ status: "invoiced", observedMax: 13, overageUnits: 3 });
  expect((await chargesOf(closed?.id ?? "")).map((row) => [row.kind, row.amount])).toEqual([
    ["prepaid_adjustment", 600],
    ["separate_invoice", 600],
  ]);
});

test("the preview is the overage charge of the close when no more reports arrive, also with a fractional override", async () => {
  const world = await subscribed({ grace: 48, meter: { unitAmount: 199 } });
  const closingId = await observe(world, 12.5);
  const preview = await harness.request(world.s.owner, "GET", `/v1/usage/periods/${closingId}/preview`);
  expect(preview.status).toBe(200);
  expect(preview.json).toMatchObject({ overageUnits: 2.5, unitPrice: 199, amount: 498 });
  const listed = await harness.request(world.s.owner, "GET", `/v1/usage/periods?license=${world.licenseId}`);
  expect((listed.json as { data: { charge: number }[] }).data[0]?.charge).toBe(498);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const overage = (await chargesOf(closingId)).find((row) => row.kind === "separate_invoice");
  expect(overage).toMatchObject({ units: 2.5, amount: 498 });
});

test("a trial bought as a subscription cuts its calendar month at the subscription start and the trial part is exported", async () => {
  harness.clock.set(at(1, 10, 0));
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ trialsEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const plan = await harness.request(s.owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: "trial",
    name: "Trial",
    termDefault: "trial",
    maxActivations: 1,
    features: ["reports"],
  });
  expect(plan.status).toBe(201);
  await makeUsageMeter(s.ctx, {
    key: "seats",
    labels: { en: "Seats" },
    unitAmount: 200,
    includedDefault: 10,
    createdAt: new Date("2025-12-01T00:00:00Z"),
  });
  const buyer = await newBuyer(harness, s, random);
  const request = await trialRequest(harness, s, await newInstance());
  const started = await startTrial(harness, s, { cookie: buyer.cookie }, { request: request.token });
  expect(started.status).toBe(201);
  const { licenseId } = started.json as { licenseId: string };
  await openDuePeriods(harness.deps);
  expect((await periodsOf(licenseId)).map((period) => [period.status, period.startsAt, period.subscriptionId])).toEqual(
    [["open", at(1, 1, 0), null]],
  );
  harness.clock.set(at(1, 20, 0));
  const order = await placeOrder(harness, s, buyer, {
    storePlanId: s.preset,
    interval: "P1M",
    instances: 1,
    targetLicenseId: licenseId,
  });
  const w = new StripeWorld(stripe, `mc${worlds++}x`);
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  await runDueSyncs(harness.deps);
  await openDuePeriods(harness.deps);
  await syncNow(paid.subscriptionId);
  const [local] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  const [trialPart, aligned] = await periodsOf(licenseId);
  expect(trialPart).toMatchObject({ status: "closing", endsAt: at(1, 20, 0), subscriptionId: null });
  expect(aligned).toMatchObject({ status: "open", startsAt: at(1, 20, 0), subscriptionId: local?.id });
  await closeAfterGrace(48);
  expect((await periodsOf(licenseId))[0]?.status).toBe("exported");
  expect(createdInvoices()).toHaveLength(0);
});

test("a repurchase of an ended license opens a period aligned to the new subscription", async () => {
  const world = await subscribed({ grace: 48 });
  const [item] = world.subscription.items.data as [Item];
  harness.clock.set(new Date(item.current_period_end * 1000 + 60_000));
  await cancel(world, { endedAt: item.current_period_end, reason: "cancellation_requested" });
  await closeAfterGrace(48);
  harness.clock.advance(5 * 86_400_000);
  const host = await storeHostOf(harness.deps, world.s.host);
  const session = await harness.db.transaction((tx) =>
    createStoreSession(harness.deps, tx, host, world.who.id, { ip: "203.0.113.9", userAgent: null }),
  );
  const again = await placeOrder(
    harness,
    world.s,
    { ...world.who, cookie: `mk_store_test=${session.cookie}` },
    {
      storePlanId: world.s.preset,
      interval: "P1M",
      instances: 2,
      targetLicenseId: world.licenseId,
    },
  );
  const w = new StripeWorld(stripe, `mc${worlds++}x`);
  const paid = await w.paySubscription(harness, again, harness.clock.now());
  await deliver(harness, stripe, world.s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  await runDueSyncs(harness.deps);
  await openDuePeriods(harness.deps);
  await syncNow(paid.subscriptionId);
  const [local] = await harness.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, paid.subscriptionId));
  const open = (await periodsOf(world.licenseId)).filter((period) => period.status === "open");
  expect(open).toHaveLength(1);
  expect(open[0]).toMatchObject({ subscriptionId: local?.id, startsAt: local?.currentPeriodStart });
});

test("a period in Stripe whose adoption keeps failing without usage.metering fails instead of being exported", async () => {
  const world = await subscribed({ grace: 48 });
  await setting(world.s.vendorId, "metering.retryWindowHours", 3);
  const closingId = await observe(world, 14);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  await forgetCommit(closingId);
  await lockMetering();
  stripe.failing.set("read", () => true);
  harness.clock.advance(5 * HOUR_MS);
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "failed" });
  expect((await eventsOf(harness, world.s.vendorId, "usage.invoice_failed"))[0]?.data).toMatchObject({
    reason: "stripe_error",
  });
});

test("a claimed period without usage.metering and with a revoked connection fails with Reconnect Stripe", async () => {
  const world = await subscribed({ grace: 48 });
  const closingId = await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  harness.clock.advance(50 * HOUR_MS);
  await tickUsagePeriods(harness.deps);
  await lockMetering();
  await harness.db
    .update(stripeConnections)
    .set({ status: "revoked" })
    .where(eq(stripeConnections.id, world.s.connectionId));
  await closeClaimedPeriods(harness.deps);
  expect((await periodsOf(world.licenseId))[0]).toMatchObject({ id: closingId, status: "failed" });
  expect((await eventsOf(harness, world.s.vendorId, "usage.invoice_failed"))[0]?.data).toMatchObject({
    reason: "stripe_connection",
  });
});

async function paymentFailed(world: World, periodId: string) {
  const client = stripe.client({ secretKey: "unused" });
  const stray = await client.createInvoice(
    { customer: "cus_x", metadata: { marquekey_usage_period: periodId } },
    `stray-${periodId}`,
  );
  (stripe.invoices.get(stray.id) as StripeInvoice).status = "open";
  const response = await deliver(harness, stripe, world.s.connectionId, {
    id: world.w.id("evt"),
    type: "invoice.payment_failed",
    object: stray.id,
  });
  expect(response.status).toBe(200);
}

test("a payment failure is only taken for a period being billed or one of its invoices, and never across modes", async () => {
  const world = await subscribed({ grace: 48 });
  const periodId = await observe(world, 14);
  await harness.db.update(usagePeriods).set({ status: "skipped" }).where(eq(usagePeriods.id, periodId));
  await paymentFailed(world, periodId);
  expect((await periodsOf(world.licenseId))[0]?.anomalies).toEqual([]);
  const live = fixtureContextOf(harness, "metering-live", {
    vendorId: world.s.vendorId,
    productId: world.s.productId,
    mode: "live",
  });
  const plan = await makePlan(live);
  const license = await makeLicense(live, { plan, customer: await makeCustomer(live) });
  const meter = await makeUsageMeter(live, { key: "seats", unitAmount: 200 });
  const period = await makeUsagePeriod(live, { license, meter, status: "billing", billingPath: "separate_invoice" });
  await paymentFailed(world, period.id);
  const [row] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, period.id));
  expect(row?.anomalies).toEqual([]);
});

test("a cut period without an invoice that starts the next one uses the prepaid quantity already kept", async () => {
  const world = await subscribed({ grace: 48, paymentMethod: "pm_card_visa" });
  await observe(world, 17);
  advanceStripe(world);
  await syncNow(world.subscriptionId);
  await closeAfterGrace(48);
  const cutId = await observe(world, 20);
  harness.clock.advance(10 * 86_400_000);
  const start = Math.floor(harness.clock.now().getTime() / 1000);
  for (const item of world.subscription.items.data) {
    item.current_period_start = start;
    item.current_period_end = start + 365 * 86_400;
  }
  await syncNow(world.subscriptionId);
  const [, cut, next] = await periodsOf(world.licenseId);
  expect(cut).toMatchObject({ id: cutId, status: "closing" });
  expect(Number.isInteger(cut?.months)).toBe(false);
  await harness.db
    .update(usagePeriods)
    .set({ prepaidQuantity: 7 })
    .where(eq(usagePeriods.id, next?.id ?? ""));
  await closeAfterGrace(48);
  expect((await periodsOf(world.licenseId))[1]).toMatchObject({ id: cutId, status: "invoiced" });
  expect((await chargesOf(cutId)).map((row) => [row.kind, row.units])).toEqual([
    ["prepaid_adjustment", 3],
    ["separate_invoice", 3],
  ]);
});
