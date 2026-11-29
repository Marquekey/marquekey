import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { makeActivationLink } from "../testing/activation-links.factory.ts";
import { makeActivation, makeOfflineRequest } from "../testing/activations.factory.ts";
import { makeBrand, makeBrandAsset, makeBrandDomain, makeBrandPaletteToken } from "../testing/brands.factory.ts";
import { makeContact, makeCustomer } from "../testing/customers.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { makeEmailTemplate } from "../testing/email-templates.factory.ts";
import {
  createFixtureContext,
  type FixtureContext,
  fixtureCompositePublicKey,
  withMode,
  withVendor,
} from "../testing/fixtures.ts";
import { makeLicenseCommercial } from "../testing/license-commercial.factory.ts";
import { makeLicense } from "../testing/licenses.factory.ts";
import { makeOrder } from "../testing/orders.factory.ts";
import { makePaymentLink } from "../testing/payment-links.factory.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makePlan } from "../testing/plans.factory.ts";
import { makePortalOfflineUpload } from "../testing/portal.factory.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeReseller } from "../testing/resellers.factory.ts";
import { makeSalesContact } from "../testing/sales-contacts.factory.ts";
import {
  makeAddon,
  makePlanStoreTerms,
  makePrice,
  makeStorePlan,
  makeSupportLevel,
} from "../testing/store-pricing.factory.ts";
import { makeStoreSettings } from "../testing/store-settings.factory.ts";
import { makeStoreCustomer, makeStoreSession, makeStoreSocialProvider } from "../testing/store-users.factory.ts";
import { makeStripeConnection, makeStripeCustomer, makeStripeEvent } from "../testing/stripe.factory.ts";
import { makeSubscription } from "../testing/subscriptions.factory.ts";
import { makeTextOverride } from "../testing/text-overrides.factory.ts";
import { makeTrial, makeTrialAbuseSignal, makeTrialClaim } from "../testing/trials.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("orders");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant(): Promise<FixtureContext> {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

async function licensed(ctx: FixtureContext) {
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer });
  return { customer, license };
}

test("every factory of the store writes its row for one tenant", async () => {
  const ctx = await tenant();
  const { customer, license } = await licensed(ctx);
  const plan = await makePlan(ctx);
  const connection = await makeStripeConnection(ctx);
  const storeCustomer = await makeStoreCustomer(ctx);
  const brand = await makeBrand(ctx);
  await makeStoreSettings(ctx);
  await makePrice(ctx, { plan });
  await makePlanStoreTerms(ctx, { plan });
  const storePlan = await makeStorePlan(ctx, { plan });
  await makeAddon(ctx);
  await makeSupportLevel(ctx);
  await makeLicenseCommercial(ctx, { license, storePlanId: storePlan.id });
  await makeStoreSession(ctx, { storeCustomer });
  await makeStoreSocialProvider(ctx);
  await makeStripeCustomer(ctx, { connection, customer });
  await makeStripeEvent(ctx, { connection });
  const order = await makeOrder(ctx, { customer, connection, licenseId: license.id, storePlanId: storePlan.id });
  await makeSubscription(ctx, { license, connection });
  await makePaymentLink(ctx, { customer, contact: await makeContact(ctx, { customer }), orderId: order.id });
  await makeSalesContact(ctx);
  const trialLicense = await licensed(ctx);
  const trial = await makeTrial(ctx, { ...trialLicense, storeCustomer });
  await makeTrialClaim(ctx, { trial });
  await makeTrialAbuseSignal(ctx);
  const activation = await makeActivation(ctx, { license });
  await makeActivationLink(ctx, {
    license,
    redeemedAt: new Date("2025-12-01T00:05:00Z"),
    activationId: activation.id,
  });
  await makePortalOfflineUpload(ctx, { storeCustomer, offlineRequest: await makeOfflineRequest(ctx) });
  await makeBrandAsset(ctx, { brand });
  await makeBrandPaletteToken(ctx, { brand });
  await makeBrandDomain(ctx, { brand });
  await makeEmailTemplate(ctx);
  await makeEmailTemplate(ctx, { productId: null });
  await makeTextOverride(ctx);
  const [row] = await sql<{ count: number }[]>`select count(*)::int as count from orders
    where vendor_id = ${ctx.tenant.vendorId}`;
  assert.equal(row?.count, 1);
});

test("store rows cannot point to parents of another vendor or another mode", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const { customer, license } = await licensed(ctx);
  const connection = await makeStripeConnection(ctx);
  const live = withMode(ctx, "live");
  assert.equal((await pgFailure(makeOrder(live, { customer, connection })))?.code, "23503");
  assert.equal((await pgFailure(makeSubscription(live, { license, connection })))?.code, "23503");
  assert.equal((await pgFailure(makeLicenseCommercial(live, { license })))?.code, "23503");
  const foreign = withVendor(ctx, other.tenant.vendorId);
  assert.equal((await pgFailure(makeStripeCustomer(foreign, { connection, customer })))?.code, "23503");
  const otherConnection = await makeStripeConnection(other);
  const update = sql`update product_modes set stripe_connection_id = ${otherConnection.id}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = 'test'`;
  assert.deepEqual(await pgFailure(update), { code: "23503", constraint: "product_modes_stripe_connections_fk" });
  await sql`update product_modes set stripe_connection_id = ${connection.id}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = 'test'`;
});

test("a Stripe connection matches livemode to its mode, and one test account serves one test mode", async () => {
  const ctx = await tenant();
  assert.deepEqual(await pgFailure(makeStripeConnection(ctx, { livemode: true })), {
    code: "23514",
    constraint: "stripe_connections_livemode",
  });
  const first = await makeStripeConnection(ctx);
  assert.deepEqual(await pgFailure(makeStripeConnection(ctx, { accountId: first.accountId })), {
    code: "23505",
    constraint: "stripe_connections_test_account",
  });
  await makeStripeConnection(withMode(ctx, "live"), { accountId: first.accountId });
  await sql`update stripe_connections set status = 'disconnected', disconnected_at = now(),
    secret_enc = null, webhook_secret_enc = null where id = ${first.id}`;
  await makeStripeConnection(ctx, { accountId: first.accountId });
  assert.deepEqual(await pgFailure(makeStripeConnection(ctx, { status: "disconnected", disconnectedAt: new Date() })), {
    code: "23514",
    constraint: "stripe_connections_api_key_secrets",
  });
});

test("an order has one payment source, one pending order per license and unique Stripe ids", async () => {
  const ctx = await tenant();
  const { customer, license } = await licensed(ctx);
  const connection = await makeStripeConnection(ctx);
  assert.deepEqual(await pgFailure(makeOrder(ctx, { customer, connection, stripeConnectionId: null })), {
    code: "23514",
    constraint: "orders_payment_source",
  });
  const pending = await makeOrder(ctx, { customer, connection, licenseId: license.id, stripePaymentIntentId: "pi_1" });
  assert.deepEqual(await pgFailure(makeOrder(ctx, { customer, connection, licenseId: license.id })), {
    code: "23505",
    constraint: "orders_one_pending_per_license",
  });
  await sql`update orders set status = 'paid' where id = ${pending.id}`;
  await makeOrder(ctx, { customer, connection, licenseId: license.id, stripeCheckoutSessionId: "cs_1" });
  assert.deepEqual(await pgFailure(makeOrder(ctx, { customer, connection, stripePaymentIntentId: "pi_1" })), {
    code: "23505",
    constraint: "orders_stripe_payment_intent_id",
  });
  assert.deepEqual(await pgFailure(makeOrder(ctx, { customer, connection, stripeCheckoutSessionId: "cs_1" })), {
    code: "23505",
    constraint: "orders_stripe_checkout_session_id_key",
  });
  assert.deepEqual(await pgFailure(makeOrder(ctx, { customer, connection, status: "mismatch" })), {
    code: "23514",
    constraint: "orders_mismatch_reason",
  });
});

test("a reseller subscription has no license, every other one has, and one live subscription per license and kind", async () => {
  const ctx = await tenant();
  const { license } = await licensed(ctx);
  const connection = await makeStripeConnection(ctx);
  const reseller = await makeReseller(ctx);
  assert.deepEqual(await pgFailure(makeSubscription(ctx, { license: null, connection })), {
    code: "23514",
    constraint: "subscriptions_license_by_kind",
  });
  assert.deepEqual(await pgFailure(makeSubscription(ctx, { license, connection, kind: "reseller" })), {
    code: "23514",
    constraint: "subscriptions_license_by_kind",
  });
  assert.deepEqual(await pgFailure(makeSubscription(ctx, { license: null, connection, kind: "reseller" })), {
    code: "23514",
    constraint: "subscriptions_reseller_kind",
  });
  await makeSubscription(ctx, { license: null, connection, kind: "reseller", resellerId: reseller.id });
  await makeSubscription(ctx, { license, connection });
  assert.deepEqual(await pgFailure(makeSubscription(ctx, { license, connection, status: "past_due" })), {
    code: "23505",
    constraint: "subscriptions_live_per_license",
  });
  await makeSubscription(ctx, { license, connection, kind: "support" });
  await makeSubscription(ctx, { license, connection, status: "canceled" });
});

test("a trial is one per customer, store customer and instance in its product and mode", async () => {
  const ctx = await tenant();
  const storeCustomer = await makeStoreCustomer(ctx);
  const first = await licensed(ctx);
  const instance = {
    source: "instance" as const,
    instanceJkt: "jkt-1",
    instancePublicKey: fixtureCompositePublicKey(ctx.random),
    nonceHash: "a".repeat(64),
  };
  await makeTrial(ctx, { ...first, storeCustomer, ...instance });
  const second = await licensed(ctx);
  assert.deepEqual(await pgFailure(makeTrial(ctx, { ...second, storeCustomer })), {
    code: "23505",
    constraint: "trials_store_customer",
  });
  const otherBuyer = await makeStoreCustomer(ctx);
  assert.deepEqual(
    await pgFailure(makeTrial(ctx, { ...second, customer: first.customer, storeCustomer: otherBuyer })),
    { code: "23505", constraint: "trials_customer" },
  );
  assert.deepEqual(
    await pgFailure(
      makeTrial(ctx, {
        ...second,
        storeCustomer: otherBuyer,
        ...instance,
        instancePublicKey: fixtureCompositePublicKey(ctx.random),
        nonceHash: "b".repeat(64),
      }),
    ),
    { code: "23505", constraint: "trials_instance_jkt" },
  );
  assert.deepEqual(await pgFailure(makeTrial(ctx, { ...second, storeCustomer: otherBuyer, source: "instance" })), {
    code: "23514",
    constraint: "trials_request_source",
  });
  await makeTrial(ctx, { ...second, storeCustomer: otherBuyer });
});

test("the store settings start with everything off and reject an unknown pricing model", async () => {
  const ctx = await tenant();
  const row = await makeStoreSettings(ctx);
  const [stored] = await sql<{ store_enabled: boolean; pricing_models: string[]; currency: string }[]>`
    select store_enabled, pricing_models, currency from store_settings
     where vendor_id = ${row.vendorId} and product_id = ${row.productId} and mode = ${row.mode}`;
  assert.deepEqual(stored, { store_enabled: false, pricing_models: ["plans"], currency: "usd" });
  assert.deepEqual(await pgFailure(makeStoreSettings(withMode(ctx, "live"), { pricingModels: [] })), {
    code: "23514",
    constraint: "store_settings_pricing_models",
  });
  assert.deepEqual(await pgFailure(makeStoreSettings(withMode(ctx, "live"), { currency: "USD" })), {
    code: "23514",
    constraint: "store_settings_currency_format",
  });
});
