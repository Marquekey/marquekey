import { afterAll, beforeAll, expect, test } from "bun:test";
import { platformBillingSettings, platformStripeEvents, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { events } from "@marquekey/db/events";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { MANUAL_WEBHOOK_SECRET_AAD } from "./cloud-billing.service.ts";
import { sweepSubscriptions } from "./cloud-billing.sweep.ts";
import { type BillingLab, openBillingLab } from "./test/cloud-billing.lab.ts";

const harness = useHarness("cloud_billing_webhook");
let lab: BillingLab;
const sweepDeps = () => ({ ...lab.deps, db: harness.apiDeps.db, rowLevelSecurity: harness.apiDeps.rowLevelSecurity });
const MINUTE = 60_000;

beforeAll(async () => {
  lab = await openBillingLab(harness);
  await lab.insertKey();
});

async function planKeyOf(vendorId: string) {
  const plan = await lab.planOf(vendorId);
  const [row] = await harness.db
    .select({ key: cloudPlans.key })
    .from(cloudPlans)
    .where(eq(cloudPlans.id, plan?.planId ?? ""));
  return row?.key ?? null;
}

async function eventsOf(vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}

async function receipts() {
  return (await harness.db.select().from(platformStripeEvents)).length;
}

async function paidVendor(planKey = "starter") {
  const owner = await lab.vendorOn();
  const sessionId = await lab.checkout(owner, planKey);
  const subscriptionId = lab.fake.payCheckout(sessionId);
  return { owner, sessionId, subscriptionId };
}

test("a bad, old or missing signature answers 400, stores nothing and keeps the last error", async () => {
  const { owner, subscriptionId } = await paidVendor();
  const object = lab.fake.objectOf(subscriptionId);
  const before = await receipts();
  const now = harness.clock.now().getTime();
  const answers = [
    await lab.deliver("customer.subscription.created", object, { secret: "whsec_other" }),
    await lab.deliver("customer.subscription.created", object, { at: new Date(now - 6 * MINUTE) }),
    await lab.deliver("customer.subscription.created", object, { at: new Date(now + 6 * MINUTE) }),
    await lab.post({ payload: "{}", header: "" }),
  ];
  const signed = lab.fake.signedEvent("customer.subscription.created", object, "whsec_cloud_billing_primary");
  answers.push(await lab.post({ ...signed, payload: signed.payload.replace("active", "canceled") }));
  for (const answer of answers) {
    expect([answer.status, answer.json?.code]).toEqual([400, "invalid_webhook_signature"]);
  }
  expect(await receipts()).toBe(before);
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
  const [settings] = await harness.db.select().from(platformBillingSettings);
  expect(settings?.webhookLastError).toContain("invalid Stripe signature");
});

test("the manual signing secret is accepted next to the endpoint one", async () => {
  await harness.db.update(platformBillingSettings).set({
    manualWebhookSecretEnc: await harness.deps.secrets.seal(
      harness.db,
      "instance",
      "whsec_manual",
      MANUAL_WEBHOOK_SECRET_AAD,
    ),
  });
  const { owner, sessionId } = await paidVendor();
  const response = await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId), {
    secret: "whsec_manual",
  });
  expect(response.status).toBe(200);
  expect(await planKeyOf(owner.vendorId)).toBe("starter");
});

test("the same event twice applies once", async () => {
  const { owner, sessionId } = await paidVendor();
  const signed = lab.fake.signedEvent(
    "checkout.session.completed",
    lab.fake.objectOf(sessionId),
    "whsec_cloud_billing_primary",
  );
  expect((await lab.post(signed)).status).toBe(200);
  expect((await lab.post(signed)).status).toBe(200);
  expect(await eventsOf(owner.vendorId, "vendor.plan_changed")).toHaveLength(1);
  expect(await eventsOf(owner.vendorId, "billing.subscription_updated")).toHaveLength(1);
});

test("an update read before the last applied one changes nothing, whatever order the events arrive", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  harness.clock.advance(MINUTE);
  lab.fake.setStatus(subscriptionId, "canceled");
  await lab.deliver("customer.subscription.deleted", lab.fake.objectOf(subscriptionId));
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
  await harness.db
    .update(vendorSubscriptions)
    .set({ stripeReadAt: new Date(harness.clock.now().getTime() + MINUTE) })
    .where(eq(vendorSubscriptions.vendorId, owner.vendorId));
  lab.fake.setStatus(subscriptionId, "active");
  expect((await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId))).status).toBe(200);
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
});

test("past_due keeps the plan and stores past_due_since only the first time; paying clears it", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  lab.fake.setStatus(subscriptionId, "past_due");
  await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId));
  const first = (await lab.subscriptionOf(owner.vendorId))?.pastDueSince;
  expect(first).toEqual(harness.clock.now());
  harness.clock.advance(MINUTE);
  await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId));
  expect((await lab.subscriptionOf(owner.vendorId))?.pastDueSince).toEqual(first ?? null);
  expect(await planKeyOf(owner.vendorId)).toBe("starter");
  lab.fake.setStatus(subscriptionId, "active");
  const invoice = (lab.fake.objectOf(subscriptionId) as { latest_invoice: string }).latest_invoice;
  await lab.deliver("invoice.paid", lab.fake.objectOf(invoice));
  expect(await lab.subscriptionOf(owner.vendorId)).toMatchObject({ status: "active", pastDueSince: null });
});

test("unpaid falls back to Dev as dunning; a plan of the operator is never replaced", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  lab.fake.setStatus(subscriptionId, "unpaid");
  await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId));
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
  const [change] = await eventsOf(owner.vendorId, "vendor.plan_changed").then((rows) =>
    rows.filter((row) => (row.data as { reason?: string }).reason === "dunning"),
  );
  expect(change).toBeDefined();

  const managed = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(managed.sessionId));
  await harness.db
    .update(vendorPlans)
    .set({ planId: await lab.planId("enterprise") })
    .where(eq(vendorPlans.vendorId, managed.owner.vendorId));
  lab.fake.setStatus(managed.subscriptionId, "canceled");
  await lab.deliver("customer.subscription.deleted", lab.fake.objectOf(managed.subscriptionId));
  expect(await planKeyOf(managed.owner.vendorId)).toBe("enterprise");
});

test("an active read does not replace a plan of the operator while the subscription is alive", async () => {
  const { owner, sessionId } = await paidVendor();
  await harness.db
    .update(vendorPlans)
    .set({ planId: await lab.planId("enterprise") })
    .where(eq(vendorPlans.vendorId, owner.vendorId));
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  expect(await planKeyOf(owner.vendorId)).toBe("enterprise");
  const [ignored] = await eventsOf(owner.vendorId, "billing.subscription_ignored");
  expect(ignored?.data).toMatchObject({ reason: "custom_plan" });
});

test("a double checkout cancels and refunds the second subscription and keeps the first", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  const customer = (await lab.subscriptionOf(owner.vendorId))?.stripeCustomerId ?? "";
  const second = await lab.fake.client.createCheckoutSession(
    {
      mode: "subscription",
      customer,
      client_reference_id: owner.vendorId,
      line_items: [
        {
          price_data: {
            product: (await lab.productOf("starter")) ?? "",
            unit_amount: 2_900,
            currency: "usd",
            recurring: { interval: "month" },
          },
          quantity: 1,
        },
      ],
      subscription_data: { metadata: { vendorId: owner.vendorId } },
      success_url: "https://example.test/ok",
    },
    newId("evt_", harness.clock.now()),
  );
  const secondSubscription = lab.fake.payCheckout(second.id);
  expect((await lab.deliver("checkout.session.completed", lab.fake.objectOf(second.id))).status).toBe(200);
  expect((lab.fake.objectOf(secondSubscription) as { status: string }).status).toBe("canceled");
  expect(lab.fake.requests.some((request) => request.method === "POST" && request.path === "/v1/refunds")).toBe(true);
  expect((await lab.subscriptionOf(owner.vendorId))?.stripeSubscriptionId).toBe(subscriptionId);
  expect(await eventsOf(owner.vendorId, "billing.double_checkout")).toHaveLength(1);
});

test("refunds and disputes are recorded without changing the plan", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  const invoice = (lab.fake.objectOf(subscriptionId) as { latest_invoice: string }).latest_invoice;
  const paymentIntentId = await lab.fake.client.findInvoicePaymentIntent(invoice);
  const chargeId = (await lab.fake.client.getPaymentIntent(paymentIntentId ?? "")).latest_charge ?? "";
  await lab.fake.client.createRefund({ charge: chargeId }, newId("evt_", harness.clock.now()));
  expect((await lab.deliver("charge.refunded", lab.fake.objectOf(chargeId))).status).toBe(200);
  const dispute = { id: "du_test_1", object: "dispute", charge: chargeId };
  expect((await lab.deliver("charge.dispute.created", dispute)).status).toBe(200);
  expect(await eventsOf(owner.vendorId, "billing.charge_refunded")).toHaveLength(1);
  expect(await eventsOf(owner.vendorId, "billing.charge_disputed")).toHaveLength(1);
  expect(await planKeyOf(owner.vendorId)).toBe("starter");
});

test("an event whose metadata names another vendor than the customer of its subscription is ignored", async () => {
  const victim = await lab.vendorOn();
  const { owner, subscriptionId } = await paidVendor();
  await harness.db
    .insert(vendorSubscriptions)
    .values({ vendorId: victim.vendorId, stripeCustomerId: `cus_${victim.vendorId.slice(-8)}`, status: "canceled" });
  const forged = { ...lab.fake.objectOf(subscriptionId), metadata: { vendorId: victim.vendorId } };
  lab.fake.setMetadata(subscriptionId, { vendorId: victim.vendorId });
  expect((await lab.deliver("customer.subscription.updated", forged)).status).toBe(200);
  expect(await planKeyOf(victim.vendorId)).toBe("dev");
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
});

test("the daily sweep applies a subscription whose webhook was lost and deletes old receipts", async () => {
  const { owner, sessionId, subscriptionId } = await paidVendor();
  await lab.deliver("checkout.session.completed", lab.fake.objectOf(sessionId));
  harness.clock.advance(31 * 24 * 60 * MINUTE);
  lab.fake.setStatus(subscriptionId, "canceled");
  await harness.db.insert(platformStripeEvents).values({
    id: "evt_old_receipt",
    type: "invoice.paid",
    receivedAt: addDays(harness.clock.now(), -400),
  });
  expect(await sweepSubscriptions(sweepDeps())).toBe("swept");
  expect(await planKeyOf(owner.vendorId)).toBe("dev");
  const old = await harness.db
    .select()
    .from(platformStripeEvents)
    .where(eq(platformStripeEvents.id, "evt_old_receipt"));
  expect(old).toHaveLength(0);
});

let issuer: MarquekeyIssuer | null = null;

afterAll(async () => {
  await issuer?.close();
});

test("without the operator license the webhook still applies events", async () => {
  issuer = await startMarquekeyIssuer(() => harness.clock.now());
  const unlicensed = await openBillingLab(harness, { marquekeyPublicKeys: [issuer.publicKey], fake: lab.fake });
  const owner = await lab.vendorOn();
  const sessionId = await unlicensed.checkout(owner, "growth");
  lab.fake.payCheckout(sessionId);
  expect((await unlicensed.deliver("checkout.session.completed", lab.fake.objectOf(sessionId))).status).toBe(200);
  expect(await planKeyOf(owner.vendorId)).toBe("growth");
});
