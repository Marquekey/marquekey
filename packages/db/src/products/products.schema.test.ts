import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "postgres";
import { productHosts } from "../product-hosts/product-hosts.schema.ts";
import { makeApiKey } from "../testing/api-keys.factory.ts";
import { makeCustomer } from "../testing/customers.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, fixtureId, withMode, withReseller } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeReseller } from "../testing/resellers.factory.ts";
import { makeIssuerKey, makeRoot } from "../testing/trust.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";
import { makeWebhook } from "../testing/webhooks.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("products");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant() {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

test("a product is born with its test and live modes", async () => {
  const ctx = await tenant();
  const rows = await sql<{ mode: string }[]>`select mode from product_modes
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} order by mode`;
  assert.deepEqual(
    rows.map((row) => row.mode),
    ["live", "test"],
  );
});

test("a mode cannot point to the root or the issuer of the other mode", async () => {
  const ctx = await tenant();
  const root = await makeRoot(ctx);
  const issuer = await makeIssuerKey(ctx);
  const live = await pgFailure(sql`update product_modes set root_id = ${root.id}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = 'live'`);
  assert.deepEqual(live, { code: "23503", constraint: "product_modes_roots_fk" });
  const issuerLive = await pgFailure(sql`update product_modes set active_issuer_kid = ${issuer.kid}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = 'live'`);
  assert.deepEqual(issuerLive, { code: "23503", constraint: "product_modes_issuer_keys_fk" });
  await sql`update product_modes set root_id = ${root.id}, active_issuer_kid = ${issuer.kid}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = 'test'`;
});

test("an active server root keeps its sealed key, a compromised one drops it, and a raw key is used once", async () => {
  const ctx = await tenant();
  assert.deepEqual(await pgFailure(makeRoot(ctx, { privateKeyEnc: null })), {
    code: "23514",
    constraint: "roots_active_server_key",
  });
  assert.deepEqual(await pgFailure(makeRoot(ctx, { status: "compromised" })), {
    code: "23514",
    constraint: "roots_compromised_sealed",
  });
  assert.deepEqual(await pgFailure(makeRoot(ctx, { custody: "root_app" })), {
    code: "23514",
    constraint: "roots_server_custody",
  });
  const first = await makeRoot(ctx, { status: "retired" });
  const reused = first.publicKey.replace(/^mk_pub_[a-z]+_/, "mk_pub_live_");
  assert.deepEqual(await pgFailure(makeRoot(ctx, { status: "retired", publicKey: reused })), {
    code: "23505",
    constraint: "roots_public_key_x_key",
  });
  assert.deepEqual(await pgFailure(makeRoot(ctx, { privateKeyEnc: "plain" })), {
    code: "23514",
    constraint: "roots_private_key_enc_format",
  });
});

test("a host of a reseller needs its mode", async () => {
  const ctx = await tenant();
  const reseller = await makeReseller(ctx);
  const host = {
    id: fixtureId(ctx.random, "host_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    resellerId: reseller.id,
    host: "licenses.reseller.example.test",
    source: "txt" as const,
    verificationToken: "token",
  };
  assert.deepEqual(await pgFailure(drizzle(sql).insert(productHosts).values(host)), {
    code: "23514",
    constraint: "product_hosts_reseller_mode",
  });
  await drizzle(sql)
    .insert(productHosts)
    .values({ ...host, mode: "test" });
});

test("customers and API keys of a reseller need its product and stay in its mode", async () => {
  const ctx = await tenant();
  const reseller = await makeReseller(ctx);
  const ofReseller = withReseller(ctx, reseller.id);
  assert.deepEqual(await pgFailure(makeCustomer(ofReseller, { resellerProductId: null })), {
    code: "23514",
    constraint: "customers_reseller_id_reseller_product_id",
  });
  assert.equal((await pgFailure(makeCustomer(withMode(ofReseller, "live"))))?.code, "23503");
  assert.equal((await pgFailure(makeApiKey(withMode(ofReseller, "live"))))?.code, "23503");
  assert.equal((await makeApiKey(ofReseller)).resellerId, reseller.id);
});

test("API keys and webhooks of a reseller only list the product of the reseller", async () => {
  const ctx = await tenant();
  const reseller = await makeReseller(ctx);
  const ofReseller = withReseller(ctx, reseller.id);
  const otherProduct = fixtureId(ctx.random, "prod_");
  assert.deepEqual(await pgFailure(makeApiKey(ofReseller, { productIds: [otherProduct] })), {
    code: "23514",
    constraint: "api_keys_reseller_product_ids",
  });
  assert.deepEqual(await pgFailure(makeWebhook(ofReseller, { productIds: null })), {
    code: "23514",
    constraint: "webhooks_reseller_product_ids",
  });
  assert.equal((await makeWebhook(ofReseller)).resellerProductId, ctx.tenant.productId);
});

test("a row of a product in a mode the product does not have fails on the product_modes foreign key", async () => {
  const ctx = await tenant();
  const environment = withMode(ctx, "e_staging");
  assert.deepEqual(await pgFailure(makeRoot(environment)), { code: "23503", constraint: "roots_product_modes_fk" });
  const usage = await pgFailure(sql`insert into usage_reports (id, vendor_id, product_id, mode, activation_id,
    reported_at, source, usage) values ('urp_x', ${ctx.tenant.vendorId}, ${ctx.tenant.productId}, 'e_staging',
    'act_x', now(), 'online', '{}')`);
  assert.deepEqual(usage, { code: "23503", constraint: "usage_reports_product_modes_fk" });
  const event = await pgFailure(sql`insert into events (id, vendor_id, product_id, mode, at, actor_type, action)
    values ('evt_x', ${ctx.tenant.vendorId}, ${ctx.tenant.productId}, 'e_staging', now(), 'system', 'license.created')`);
  assert.deepEqual(event, { code: "23503", constraint: "events_product_modes_fk" });
});
