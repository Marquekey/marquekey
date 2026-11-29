import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { makeEvent } from "../testing/events.factory.ts";
import { createFixtureContext, type FixtureContext, fixtureId, withMode, withReseller } from "../testing/fixtures.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeReseller } from "../testing/resellers.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";
import { makeWebhook } from "../testing/webhooks.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("webhooks");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant(ctx: FixtureContext = createFixtureContext(sql)): Promise<FixtureContext> {
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

async function deliveredTo(eventId: string): Promise<string[]> {
  const rows = await sql<{ webhook_id: string }[]>`select webhook_id from webhook_deliveries
    where event_id = ${eventId} order by webhook_id`;
  return rows.map((row) => row.webhook_id);
}

test("an event is delivered to the active webhooks of its vendor, mode, product and action", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const otherProduct = { ...ctx, tenant: { ...ctx.tenant, productId: fixtureId(ctx.random, "prod_") } };
  await makeProduct(otherProduct);
  const all = await makeWebhook(ctx);
  const ofProduct = await makeWebhook(ctx, { productIds: [ctx.tenant.productId] });
  await makeWebhook(ctx, { productIds: [otherProduct.tenant.productId] });
  await makeWebhook(ctx, { active: false });
  await makeWebhook(ctx, { events: ["license.revoked"] });
  await makeWebhook(withMode(ctx, "live"));
  await makeWebhook(other);
  const event = await makeEvent(ctx);
  assert.deepEqual(await deliveredTo(event.id), [all.id, ofProduct.id].sort());
  const [delivery] = await sql<{ id: string; status: string; vendor_id: string; mode: string }[]>`
    select id, status, vendor_id, mode from webhook_deliveries where webhook_id = ${all.id}`;
  assert.match(delivery?.id ?? "", /^whd_[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.deepEqual(
    { status: delivery?.status, vendor: delivery?.vendor_id, mode: delivery?.mode },
    { status: "pending", vendor: ctx.tenant.vendorId, mode: "test" },
  );
});

test("an event without product only reaches webhooks without a product filter", async () => {
  const ctx = await tenant();
  const all = await makeWebhook(ctx);
  await makeWebhook(ctx, { productIds: [ctx.tenant.productId] });
  const event = await makeEvent(ctx, { productId: null });
  assert.deepEqual(await deliveredTo(event.id), [all.id]);
});

test("a reseller event reaches its reseller and the vendor only with full access", async () => {
  const ctx = await tenant();
  const aggregate = await makeReseller(ctx);
  const full = await makeReseller(withReseller(ctx, null), { vendorAccess: "full" });
  const vendorHook = await makeWebhook(ctx);
  const aggregateHook = await makeWebhook(withReseller(ctx, aggregate.id));
  const fullHook = await makeWebhook(withReseller(ctx, full.id));
  const ofAggregate = await makeEvent(withReseller(ctx, aggregate.id));
  const ofFull = await makeEvent(withReseller(ctx, full.id));
  const ofVendor = await makeEvent(ctx);
  assert.deepEqual(await deliveredTo(ofAggregate.id), [aggregateHook.id]);
  assert.deepEqual(await deliveredTo(ofFull.id), [fullHook.id, vendorHook.id].sort());
  assert.deepEqual(await deliveredTo(ofVendor.id), [vendorHook.id]);
});

test("a webhook of a reseller of another mode fails on the reseller foreign key", async () => {
  const ctx = await tenant();
  const reseller = await makeReseller(ctx);
  await assert.rejects(makeWebhook(withReseller(withMode(ctx, "live"), reseller.id)));
});

test("an event of the vendor without a mode reaches the live webhooks and no test webhook", async () => {
  const ctx = await tenant();
  const live = withMode(ctx, "live");
  const liveHook = await makeWebhook(live, { events: ["product.updated"] });
  await makeWebhook(ctx, { events: ["product.updated"] });
  const event = await makeEvent(ctx, { productId: null, mode: null, action: "product.updated" });
  assert.deepEqual(await deliveredTo(event.id), [liveHook.id]);
  const [delivery] = await sql<{ mode: string }[]>`select mode from webhook_deliveries where event_id = ${event.id}`;
  assert.equal(delivery?.mode, "live");
});
