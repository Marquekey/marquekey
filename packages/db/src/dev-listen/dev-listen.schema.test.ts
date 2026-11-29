import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { makeApiKey } from "../testing/api-keys.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { makeListenSession } from "../testing/dev-listen.factory.ts";
import { makeEvent } from "../testing/events.factory.ts";
import { createFixtureContext, type FixtureContext, fixtureId, withReseller } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeReseller } from "../testing/resellers.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("dev_listen");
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

async function listenTargets(eventId: string): Promise<string[]> {
  const rows = await sql<{ listen_session_id: string }[]>`select listen_session_id from webhook_deliveries
    where event_id = ${eventId} and listen_session_id is not null order by listen_session_id`;
  return rows.map((row) => row.listen_session_id);
}

test("an event of a test mode reaches the open listen sessions of its vendor, product, action and reseller", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const apiKey = await makeApiKey(ctx);
  const all = await makeListenSession(ctx, { apiKey });
  const ofProduct = await makeListenSession(ctx, { apiKey, productIds: [ctx.tenant.productId] });
  await makeListenSession(ctx, { apiKey, productIds: [fixtureId(ctx.random, "prod_")] });
  await makeListenSession(ctx, { apiKey, endedAt: new Date() });
  await makeListenSession(ctx, { apiKey, events: ["license.revoked"] });
  await makeListenSession(other, { apiKey: await makeApiKey(other) });
  const resold = withReseller(ctx, fixtureId(ctx.random, "res_"));
  await makeReseller(resold);
  await makeListenSession(resold, { apiKey: await makeApiKey(resold) });
  const event = await makeEvent(ctx);
  assert.deepEqual(await listenTargets(event.id), [all.id, ofProduct.id].sort());
});

test("a listen session is never of live mode and has exactly one credential", async () => {
  const ctx = await tenant();
  const apiKey = await makeApiKey(ctx);
  const live = await pgFailure(makeListenSession({ ...ctx, tenant: { ...ctx.tenant, mode: "live" } }, { apiKey }));
  assert.equal(live?.constraint, "dev_listen_sessions_mode");
  const both = await pgFailure(makeListenSession(ctx, { apiKey, sessionId: fixtureId(ctx.random, "ses_") }));
  assert.equal(both?.constraint, "dev_listen_sessions_one_credential");
});

test("a delivery goes to a webhook or to a listen session, never both", async () => {
  const ctx = await tenant();
  const event = await makeEvent(ctx);
  const failure = await pgFailure(sql`insert into webhook_deliveries
    (id, vendor_id, mode, event_id, event_at, status)
    values (${fixtureId(ctx.random, "whd_")}, ${ctx.tenant.vendorId}, 'test', ${event.id}, ${event.at.toISOString()}, 'pending')`);
  assert.equal(failure?.constraint, "webhook_deliveries_one_target");
});
