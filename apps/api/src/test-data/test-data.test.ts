import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { productFeatures } from "@marquekey/db/catalog";
import { contacts, customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { licenseDocuments, licenseKeys, licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { productModes } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { stripeCustomers } from "@marquekey/db/stripe";
import { testDataPurges } from "@marquekey/db/test-data";
import { makeActivationLink } from "@marquekey/db/testing/activation-links.factory";
import { makeActivation, makeOfflineRequest } from "@marquekey/db/testing/activations.factory";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseBulkOperation, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makePaymentLink } from "@marquekey/db/testing/payment-links.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makePortalOfflineUpload } from "@marquekey/db/testing/portal.factory";
import { makeProductFeature } from "@marquekey/db/testing/products.factory";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import { makeStripeConnection, makeStripeCustomer } from "@marquekey/db/testing/stripe.factory";
import { makeStripeCancellation, makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeTrial, makeTrialAbuseSignal, makeTrialClaim } from "@marquekey/db/testing/trials.factory";
import { makeUsageInvoiceItem, makeUsagePeriod } from "@marquekey/db/testing/usage.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { usageReports } from "@marquekey/db/usage";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, ne } from "drizzle-orm";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { discoverPurges } from "./test-data.purge.registry.ts";
import { runTestDataPurges } from "./test-data.service.ts";

const random = seededRandom("test-data");
const harness = useHarness("test_data");
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface PurgeView {
  id: string;
  status: string;
  deleted: Record<string, number>;
}

let counter = 0;
async function newProduct() {
  const response = await harness.request(owner(), "POST", "/v1/products", {
    slug: `purge-${counter++}`,
    name: "Purge product",
  });
  return response.json as { id: string; slug: string };
}

async function seedMode(productId: string, mode: "test" | "live", licensesCount = 1) {
  const ctx = createFixtureContext(harness.sql, {
    seed: `test-data:${counter++}`,
    tenant: { vendorId, productId, mode },
  });
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  await makeContact(ctx, { customer });
  for (let index = 0; index < licensesCount; index += 1) {
    const license = await makeLicense(ctx, { plan, customer });
    await makeLicenseKey(ctx, { license });
    const activation = await makeActivation(ctx, { license });
    await harness.db.insert(licenseDocuments).values({
      jti: fixtureId(ctx.random, "doc_"),
      vendorId,
      productId,
      mode,
      licenseId: license.id,
      activationId: activation.id,
      kid: "iss_1",
      termsHash: "c".repeat(64),
      iat: FIXED_NOW,
      exp: addDays(FIXED_NOW, 30),
    });
    await harness.db.insert(usageReports).values({
      id: fixtureId(ctx.random, "usg_"),
      vendorId,
      productId,
      mode,
      activationId: activation.id,
      reportedAt: FIXED_NOW,
      source: "online",
      usage: { seats: 1 },
    });
  }
  const event = await makeEvent(ctx);
  const webhook = await makeWebhook(ctx);
  await harness.db.insert(webhookDeliveries).values({
    id: fixtureId(ctx.random, "whd_"),
    vendorId,
    mode,
    webhookId: webhook.id,
    eventId: event.id,
    eventAt: FIXED_NOW,
  });
  return { plan, customer };
}

async function tally(productId: string, mode: "test" | "live") {
  const of = async (query: Promise<{ total: number }[]>) => (await query)[0]?.total ?? 0;
  return {
    licenses: await of(
      harness.db
        .select({ total: count() })
        .from(licenses)
        .where(and(eq(licenses.productId, productId), eq(licenses.mode, mode))),
    ),
    keys: await of(
      harness.db
        .select({ total: count() })
        .from(licenseKeys)
        .where(and(eq(licenseKeys.productId, productId), eq(licenseKeys.mode, mode))),
    ),
    activations: await of(
      harness.db
        .select({ total: count() })
        .from(activations)
        .where(and(eq(activations.productId, productId), eq(activations.mode, mode))),
    ),
    documents: await of(
      harness.db
        .select({ total: count() })
        .from(licenseDocuments)
        .where(and(eq(licenseDocuments.productId, productId), eq(licenseDocuments.mode, mode))),
    ),
    usage: await of(
      harness.db
        .select({ total: count() })
        .from(usageReports)
        .where(and(eq(usageReports.productId, productId), eq(usageReports.mode, mode))),
    ),
    events: await of(
      harness.db
        .select({ total: count() })
        .from(events)
        .where(and(eq(events.productId, productId), eq(events.mode, mode), eq(events.action, "license.created"))),
    ),
    plans: await of(
      harness.db
        .select({ total: count() })
        .from(plans)
        .where(and(eq(plans.productId, productId), eq(plans.mode, mode))),
    ),
    custom: await of(
      harness.db
        .select({ total: count() })
        .from(plans)
        .where(
          and(eq(plans.productId, productId), eq(plans.mode, mode), eq(plans.slug, "custom"), eq(plans.isSystem, true)),
        ),
    ),
  };
}

async function runUntilDone(id: string) {
  for (let round = 0; round < 50; round += 1) {
    await runTestDataPurges(harness.deps);
    const [row] = await harness.db.select().from(testDataPurges).where(eq(testDataPurges.id, id));
    if (row?.status === "done") {
      return row;
    }
  }
  throw new Error("the purge did not finish");
}

test("clearing test data deletes the test rows of a product and never touches live, the catalog or the plans", async () => {
  const product = await newProduct();
  const other = await newProduct();
  await seedMode(product.id, "test", 3);
  await seedMode(product.id, "live", 2);
  await seedMode(other.id, "test", 2);
  const ctx = createFixtureContext(harness.sql, {
    seed: "test-data:catalog",
    tenant: { vendorId, productId: product.id },
  });
  await makeProductFeature(ctx, { key: "keepme" });
  const before = await tally(product.id, "live");
  expect(before.licenses).toBe(2);
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${product.id}&confirm=${product.slug}`,
  );
  expect(requested.status).toBe(202);
  const purge = requested.json as PurgeView;
  expect(purge.status).toBe("pending");
  const done = await runUntilDone(purge.id);
  expect(done.deleted).toMatchObject({ licenses: 3, activations: 3, license_documents: 3, usage_reports: 3 });
  expect(await tally(product.id, "test")).toMatchObject({
    licenses: 0,
    keys: 0,
    activations: 0,
    documents: 0,
    usage: 0,
    events: 0,
    plans: 2,
    custom: 1,
  });
  expect(await tally(product.id, "live")).toEqual(before);
  expect(await tally(other.id, "test")).toMatchObject({ licenses: 2, activations: 2, usage: 2, events: 1 });
  const features = await harness.db.select().from(productFeatures).where(eq(productFeatures.productId, product.id));
  expect(features.map((feature) => feature.key)).toEqual(["keepme"]);
  const modes = await harness.db.select().from(productModes).where(eq(productModes.productId, product.id));
  expect(modes).toHaveLength(2);
  const customersLeft = await harness.db
    .select({ total: count() })
    .from(customers)
    .where(and(eq(customers.vendorId, vendorId), ne(customers.mode, "live")));
  expect(customersLeft[0]?.total).toBeGreaterThan(0);
  const finished = await harness.request(owner(), "GET", `/v1/test-data/${purge.id}`);
  expect(finished.json).toMatchObject({ status: "done" });
  const [announced] = await harness.db.select().from(events).where(eq(events.action, "test_data.deleted"));
  expect(announced?.mode).toBeNull();
});

test("without a product it clears every product of the vendor in test mode, in batches, and live stays", async () => {
  const vendor = fixtureId(random, "ven_");
  const principal = { vendorId: vendor, mode: "test" as const, resellerId: null };
  const created = await harness.request(principal, "POST", "/v1/products", { slug: "batch-a", name: "A" });
  const productId = (created.json as { id: string }).id;
  const ctx = createFixtureContext(harness.sql, { seed: "test-data:batch", tenant: { vendorId: vendor, productId } });
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  for (let index = 0; index < 120; index += 1) {
    await makeEvent(ctx, { action: "license.created" });
  }
  await makeLicense(ctx, { plan, customer });
  const live = createFixtureContext(harness.sql, {
    seed: "test-data:batch-live",
    tenant: { vendorId: vendor, productId, mode: "live" },
  });
  const livePlan = await makePlan(live);
  const liveCustomer = await makeCustomer(live);
  await makeLicense(live, { plan: livePlan, customer: liveCustomer });
  await makeEvent(live);
  await harness.db
    .insert(instanceSettings)
    .values({ key: "testData.purgeBatchSize", value: 50 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 50 } });
  const [vendorRow] = await harness.sql<{ slug: string }[]>`select slug from vendors where id = ${vendor}`;
  const wrong = await harness.request(principal, "DELETE", "/v1/test-data?confirm=nope");
  expect(wrong.status).toBe(400);
  const requested = await harness.request(principal, "DELETE", `/v1/test-data?confirm=${vendorRow?.slug}`);
  expect(requested.status).toBe(202);
  const repeated = await harness.request(principal, "DELETE", `/v1/test-data?confirm=${vendorRow?.slug}`);
  expect((repeated.json as PurgeView).id).toBe((requested.json as PurgeView).id);
  await runTestDataPurges(harness.deps);
  const [partial] = await harness.db
    .select()
    .from(testDataPurges)
    .where(eq(testDataPurges.id, (requested.json as PurgeView).id));
  expect(partial?.status).not.toBe("pending");
  const done = await runUntilDone((requested.json as PurgeView).id);
  expect(done.deleted.events).toBeGreaterThanOrEqual(120);
  const left = await harness.db
    .select({ mode: events.mode, action: events.action })
    .from(events)
    .where(and(eq(events.vendorId, vendor), eq(events.productId, productId)));
  expect(left.filter((event) => event.mode === "test" && event.action === "license.created")).toEqual([]);
  expect(left.filter((event) => event.mode === "live" && event.action === "license.created")).toHaveLength(1);

  expect(await tally(productId, "live")).toMatchObject({ licenses: 1, plans: 2, custom: 1 });
  expect(await tally(productId, "test")).toMatchObject({ licenses: 0, plans: 2, custom: 1 });
  const contactsLeft = await harness.db.select({ total: count() }).from(contacts).where(eq(contacts.vendorId, vendor));
  expect(contactsLeft[0]?.total).toBe(0);
});

test("clearing test data asks for the slug, a dashboard session of an owner and a recent sign-in", async () => {
  const product = await newProduct();
  const path = `/v1/test-data?product=${product.id}&confirm=${product.slug}`;
  const wrongSlug = await harness.request(owner(), "DELETE", `/v1/test-data?product=${product.id}&confirm=other`);
  expect(wrongSlug.status).toBe(400);
  expect((await harness.request(owner({ role: "admin" }), "DELETE", path)).status).toBe(403);
  expect((await harness.request(owner({ credential: "cli", modeMax: "live" }), "DELETE", path)).json).toMatchObject({
    code: "panel_session_required",
  });
  expect((await harness.request(owner({ credential: "api_key", mode: "live" }), "DELETE", path)).json).toMatchObject({
    code: "panel_session_required",
  });
  expect(
    (await harness.request(owner({ authenticatedAt: addDays(FIXED_NOW, -30) }), "DELETE", path)).json,
  ).toMatchObject({ code: "reauth_required" });
  const ghost = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${fixtureId(random, "prod_")}&confirm=x`,
  );
  expect(ghost.status).toBe(404);
  const rows = await harness.db.select().from(testDataPurges).where(eq(testDataPurges.productId, product.id));
  expect(rows).toEqual([]);
});

test("a purge of another vendor answers 404 like one that does not exist", async () => {
  const product = await newProduct();
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${product.id}&confirm=${product.slug}`,
  );
  const stranger = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const foreign = await harness.request(stranger, "GET", `/v1/test-data/${(requested.json as PurgeView).id}`);
  const ghost = await harness.request(stranger, "GET", `/v1/test-data/${fixtureId(random, "tdp_")}`);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
});

test("a product purge keeps customers without licenses and customers of other products, and never deletes configuration audit", async () => {
  const product = await newProduct();
  const other = await newProduct();
  const ctx = createFixtureContext(harness.sql, {
    seed: `test-data:keep:${counter++}`,
    tenant: { vendorId, productId: product.id },
  });
  const plan = await makePlan(ctx);
  const own = await makeCustomer(ctx);
  const shared = await makeCustomer(ctx);
  const lonely = await makeCustomer(ctx);
  await makeLicense(ctx, { plan, customer: own });
  await makeLicense(ctx, { plan, customer: shared });
  const otherCtx = createFixtureContext(harness.sql, {
    seed: `test-data:keep-other:${counter++}`,
    tenant: { vendorId, productId: other.id },
  });
  await makeLicense(otherCtx, { plan: await makePlan(otherCtx), customer: shared });
  await makeEvent(ctx, { action: "catalog.updated", mode: "test" });
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${product.id}&confirm=${product.slug}`,
  );
  await runUntilDone((requested.json as PurgeView).id);
  const left = await harness.db.select({ id: customers.id }).from(customers).where(eq(customers.vendorId, vendorId));
  const ids = left.map((row) => row.id);
  expect(ids).toContain(lonely.id);
  expect(ids).toContain(shared.id);
  expect(ids).not.toContain(own.id);
  const kept = await harness.db.select().from(events).where(eq(events.action, "catalog.updated"));
  expect(kept.length).toBeGreaterThan(0);
  const created = await harness.db.select().from(events).where(eq(events.action, "product.created"));
  expect(created.find((event) => event.data.productId === product.id)).toBeDefined();
});

test("a small purge finishes in one run of the job and removes the links, orders, subscriptions, usage periods, trials and bulk operations of test mode, keeping live", async () => {
  const product = await newProduct();
  const seed = async (mode: "test" | "live") => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `test-data:store:${mode}:${counter++}`,
      tenant: { vendorId, productId: product.id, mode },
    });
    const plan = await makePlan(ctx);
    const customer = await makeCustomer(ctx);
    const contact = await makeContact(ctx, { customer });
    const license = await makeLicense(ctx, { plan, customer });
    const trialLicense = await makeLicense(ctx, { plan, customer: await makeCustomer(ctx) });
    const activation = await makeActivation(ctx, { license });
    await makeActivationLink(ctx, { license });
    await makeActivationLink(ctx, {
      license,
      redeemedAt: FIXED_NOW,
      activationId: activation.id,
    });
    const connection = await makeStripeConnection(ctx);
    const order = await makeOrder(ctx, { customer, connection, licenseId: license.id });
    await makePaymentLink(ctx, { customer, contact, orderId: order.id, status: "paid" });
    const subscription = await makeSubscription(ctx, { license, connection });
    const meter = await makeUsageMeter(ctx);
    const period = await makeUsagePeriod(ctx, { license, meter, subscriptionId: subscription.id });
    await makeUsageInvoiceItem(ctx, { period, connection });
    await makeStripeCancellation(ctx, { license, connection, orderId: order.id });
    await makeStripeCustomer(ctx, { connection, customer });
    const storeCustomer = await makeStoreCustomer(ctx);
    const trial = await makeTrial(ctx, { license: trialLicense, customer, storeCustomer });
    await makeTrialClaim(ctx, { trial });
    await makeTrialAbuseSignal(ctx);
    const offline = await makeOfflineRequest(ctx);
    await makePortalOfflineUpload(ctx, { storeCustomer, offlineRequest: offline });
    await makeLicenseBulkOperation(ctx, { license });
  };
  await seed("test");
  await seed("live");
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${product.id}&confirm=${product.slug}`,
  );
  await runTestDataPurges(harness.deps);
  const [done] = await harness.db
    .select()
    .from(testDataPurges)
    .where(eq(testDataPurges.id, (requested.json as PurgeView).id));
  expect(done?.status).toBe("done");
  for (const table of [
    "activation_links",
    "orders",
    "payment_links",
    "subscriptions",
    "usage_periods",
    "usage_invoice_items",
    "stripe_cancellations",
    "trials",
    "trial_claims",
    "trial_abuse_signals",
    "offline_requests",
    "portal_offline_uploads",
    "license_bulk_operations",
  ]) {
    const [rows] = await harness.sql<{ test: number; live: number }[]>`
      select count(*) filter (where mode = 'test')::int as test, count(*) filter (where mode = 'live')::int as live
      from ${harness.sql(table)} where product_id = ${product.id}`;
    expect(rows?.test).toBe(0);
    expect(rows?.live).toBeGreaterThan(0);
  }
  const customersOfStripe = await harness.db
    .select()
    .from(stripeCustomers)
    .where(eq(stripeCustomers.vendorId, vendorId));
  expect(customersOfStripe.map((row) => row.mode)).not.toContain("test");
  expect(customersOfStripe.map((row) => row.mode)).toContain("live");
});

test("a purge that fails is marked failed, lets the purges of other vendors finish, and resumes when asked again", async () => {
  const start = async (slug: string) => {
    const principal = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
    const created = await harness.request(principal, "POST", "/v1/products", { slug, name: slug });
    const product = created.json as { id: string; slug: string };
    const seed = async (mode: "test" | "live") => {
      const ctx = createFixtureContext(harness.sql, {
        seed: `test-data:failed:${slug}:${mode}`,
        tenant: { vendorId: principal.vendorId, productId: product.id, mode },
      });
      return makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
    };
    const license = await seed("test");
    await seed("live");
    return { principal, product, license };
  };
  const stuck = await start("stuck");
  const other = await start("other");
  const liveBefore = await tally(stuck.product.id, "live");
  await harness.sql`create table purge_blocker (license_id text not null references licenses (id))`;
  try {
    await harness.sql`insert into purge_blocker values (${stuck.license.id})`;
    const path = (product: { id: string; slug: string }) =>
      `/v1/test-data?product=${product.id}&confirm=${product.slug}`;
    const first = (await harness.request(stuck.principal, "DELETE", path(stuck.product))).json as PurgeView;
    await harness.db
      .update(testDataPurges)
      .set({ createdAt: addDays(FIXED_NOW, -1) })
      .where(eq(testDataPurges.id, first.id));
    const second = (await harness.request(other.principal, "DELETE", path(other.product))).json as PurgeView;
    await runUntilDone(second.id);
    const [failed] = await harness.db.select().from(testDataPurges).where(eq(testDataPurges.id, first.id));
    expect(failed).toMatchObject({ status: "failed", finishedAt: null });
    expect(failed?.error).toContain("purge_blocker");
    const [announced] = await harness.db.select().from(events).where(eq(events.action, "test_data.purge_failed"));
    expect(announced).toMatchObject({ vendorId: stuck.principal.vendorId, mode: null });
    expect(announced?.data).toMatchObject({ purgeId: first.id, step: "licenses" });
    expect((await harness.request(stuck.principal, "GET", `/v1/test-data/${first.id}`)).json).toMatchObject({
      status: "failed",
    });
    expect(await tally(stuck.product.id, "live")).toEqual(liveBefore);
    await harness.sql`drop table purge_blocker`;
    const retried = (await harness.request(stuck.principal, "DELETE", path(stuck.product))).json as PurgeView;
    expect(retried).toMatchObject({ id: first.id, status: "pending" });
    const done = await runUntilDone(first.id);
    expect(done.error).toBeNull();
    expect(await tally(stuck.product.id, "test")).toMatchObject({ licenses: 0 });
    expect(await tally(stuck.product.id, "live")).toEqual(liveBefore);
  } finally {
    await harness.sql`drop table if exists purge_blocker`;
  }
});

test("every table with a foreign key to a purged table is purged before it or follows it by cascade", async () => {
  const steps = (await discoverPurges()).map((purge) => purge.name);
  const tableOf = (step: string) => step.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  const positionOf = (table: string) => steps.findIndex((step) => tableOf(step) === table);
  const foreignKeys = await harness.sql<{ child: string; parent: string; name: string }[]>`
    select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent, c.conname as name
    from pg_constraint c
    where c.contype = 'f' and c.conparentid = 0 and c.confdeltype not in ('c', 'n', 'd')
      and c.conrelid <> c.confrelid`;
  const unordered = foreignKeys
    .filter((key) => positionOf(key.parent) !== -1 && positionOf(key.parent) <= positionOf(key.child))
    .map((key) => `${key.name}: ${key.child} -> ${key.parent}`)
    .sort();
  const missing = foreignKeys
    .filter((key) => positionOf(key.parent) !== -1 && positionOf(key.child) === -1)
    .map((key) => `${key.name}: ${key.child} -> ${key.parent}`)
    .sort();
  expect(missing).toEqual([]);
  expect(unordered).toEqual([]);
});
