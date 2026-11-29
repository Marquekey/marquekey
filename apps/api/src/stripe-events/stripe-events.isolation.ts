import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStripeConnection, makeStripeCustomer, makeStripeEvent } from "@marquekey/db/testing/stripe.factory";
import { makeStripeCancellation, makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { connectionSecretAad } from "../stripe-connections/stripe-connections.service.ts";
import type { PaymentFacts } from "./stripe-events.facts.ts";

const PERIOD_END = new Date("2026-02-01T00:00:00.000Z");

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const { vendorId, mode } = ctx.tenant;
  const id = fixtureId(ctx.random, "stc_");
  const secretKey = `rk_${mode === "live" ? "live" : "test"}_events${ctx.random.bytes(12).toString("hex")}`;
  const sealed = async (value: string, part: "key" | "webhook") =>
    ctx.seal ? ctx.seal(value, connectionSecretAad({ vendorId, mode, id }, part)) : fixtureSealed(ctx.random);
  const connection = await makeStripeConnection(ctx, {
    id,
    accountId: fakeAccountIdOf(secretKey),
    secretEnc: await sealed(secretKey, "key"),
    webhookSecretEnc: await sealed(`whsec_${ctx.random.bytes(16).toString("hex")}`, "webhook"),
  });
  const customer = await makeCustomer(ctx);
  const plan = await makePlan(ctx);
  const ends = PERIOD_END;
  const license = await makeLicense(ctx, {
    plan,
    customer,
    term: "subscription",
    paidThroughAt: ends,
    contractEndsAt: ends,
  });
  await makeSubscription(ctx, { license, connection, currentPeriodEnd: ends, resellerId: ctx.tenant.resellerId });
  await makeStripeCancellation(ctx, { license, connection });
  await makeStripeEvent(ctx, { connection });
  const stripeCustomer = await makeStripeCustomer(ctx, { connection, customer });
  const amount = 9_900;
  const payment: PaymentFacts = {
    sessionId: `cs_${ctx.random.bytes(8).toString("hex")}`,
    mode: "payment",
    isPaid: true,
    amount,
    currency: "usd",
    customer: stripeCustomer.stripeCustomerId,
    paymentIntentId: `pi_${ctx.random.bytes(8).toString("hex")}`,
    paidThroughAt: null,
    subscription: null,
    charge: { refunded: false, disputed: false },
  };
  await makeOrder(ctx, {
    customer,
    connection,
    kind: "perpetual",
    amount,
    status: "mismatch",
    mismatchReason: "plan_archived",
    resellerId: ctx.tenant.resellerId,
    stripePaymentIntentId: payment.paymentIntentId,
    terms: {
      request: { storePlanId: null, features: null, instances: 1, addons: [], interval: "perpetual" },
      planId: plan.id,
      quote: { kind: "perpetual", amount, currency: "usd" },
      payment,
    },
  });
}
