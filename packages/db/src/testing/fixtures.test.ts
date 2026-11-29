import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { after, before, test } from "node:test";
import { prefixedIdSchema } from "@marquekey/contracts/primitives";
import { pgTable, text } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import { modeCheck, modeColumn, productRef, resellerRef, tenantFk, tenantKey, vendorRef } from "../columns.ts";
import { createTestDatabase } from "./database.ts";
import { applyStatements, ddlFor } from "./ddl.ts";
import {
  createFixtureContext,
  defineFactory,
  fixtureCompositePublicKey,
  fixtureId,
  generateEd25519KeyPair,
  generateTotpSecret,
  seededRandom,
  withMode,
  withReseller,
  withVendor,
} from "./fixtures.ts";

const vendors = pgTable("vendors", { id: text("id").primaryKey() });

const products = pgTable(
  "products",
  { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
  (t) => [tenantKey(t, t.vendorId, t.mode), modeCheck(t.mode), tenantFk([t.vendorId], [vendors.id])],
);

const resellers = pgTable(
  "resellers",
  { id: text("id").primaryKey(), vendorId: vendorRef(), productId: productRef(), mode: modeColumn() },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId, t.mode, t.productId], [products.vendorId, products.mode, products.id]),
  ],
);

const widgets = pgTable(
  "widgets",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
  },
  (t) => [
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId, t.mode, t.productId], [products.vendorId, products.mode, products.id]),
  ],
);

type ProductRow = { id: string; vendorId: string; mode: string };
type WidgetRow = {
  id: string;
  vendorId: string;
  productId: string;
  mode: string;
  resellerId: string | null;
};
type ResellerRow = ProductRow & { productId: string };

const makeVendor = defineFactory<{ id: string }>({
  build: (ctx, overrides) => ({ id: ctx.tenant.vendorId, ...overrides }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into vendors (id) values (${row.id}) on conflict do nothing`;
  },
});

const makeProduct = defineFactory<ProductRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "prod_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into products (id, vendor_id, mode) values (${row.id}, ${row.vendorId}, ${row.mode})`;
  },
});

const makeReseller = defineFactory<ResellerRow, { product: ProductRow }>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "rsl_"),
    vendorId: ctx.tenant.vendorId,
    productId: overrides.product.id,
    mode: ctx.tenant.mode,
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into resellers (id, vendor_id, product_id, mode) values (${row.id}, ${row.vendorId}, ${row.productId}, ${row.mode})`;
  },
});

const makeWidget = defineFactory<WidgetRow, { product: ProductRow }>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "wdg_"),
    vendorId: ctx.tenant.vendorId,
    productId: overrides.product.id,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into widgets (id, vendor_id, product_id, mode, reseller_id) values (${row.id}, ${row.vendorId}, ${row.productId}, ${row.mode}, ${row.resellerId})`;
  },
});

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("fixtures");
  sql = database.sql;
  await applyStatements(sql, await ddlFor({ vendors, products, resellers, widgets }));
});

after(async () => {
  await database.drop();
});

test("a child fixture built in the tenant of its parent is inserted", async () => {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  const product = await makeProduct(ctx);
  const widget = await makeWidget(ctx, { product });
  assert.equal(widget.vendorId, product.vendorId);
  assert.equal(widget.mode, product.mode);
});

test("a child fixture built with another vendor fails on the tenant foreign key", async () => {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  const product = await makeProduct(ctx);
  const other = withVendor(ctx, fixtureId(ctx.random, "ven_"));
  await makeVendor(other);
  await assert.rejects(makeWidget(other, { product }), { code: "23503" });
});

test("a child fixture built in live mode against a test parent fails on the tenant foreign key", async () => {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  const product = await makeProduct(ctx);
  await assert.rejects(makeWidget(withMode(ctx, "live"), { product }), { code: "23503" });
});

test("a fixture with a reseller of another product fails on the reseller foreign key", async () => {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  const product = await makeProduct(ctx);
  const otherProduct = await makeProduct(ctx);
  const reseller = await makeReseller(ctx, { product: otherProduct });
  await assert.rejects(makeWidget(withReseller(ctx, reseller.id), { product }), { code: "23503" });
  const own = await makeReseller(ctx, { product });
  const widget = await makeWidget(withReseller(ctx, own.id), { product });
  assert.equal(widget.resellerId, own.id);
});

test("generated ids are valid prefixed ULIDs", () => {
  const random = seededRandom("ids");
  for (let i = 0; i < 200; i++) {
    assert.equal(prefixedIdSchema("ven_").safeParse(fixtureId(random, "ven_")).success, true);
  }
});

test("withVendor and withMode do not mutate the original context", () => {
  const ctx = createFixtureContext(sql, { seed: "s" });
  const other = withMode(withVendor(ctx, "ven_other"), "live");
  assert.equal(ctx.tenant.mode, "test");
  assert.notEqual(ctx.tenant.vendorId, "ven_other");
  assert.equal(other.tenant.mode, "live");
});

test("the same seed reproduces the same ids and different seeds do not", () => {
  assert.equal(fixtureId(seededRandom("a"), "ven_"), fixtureId(seededRandom("a"), "ven_"));
  assert.notEqual(fixtureId(seededRandom("a"), "ven_"), fixtureId(seededRandom("b"), "ven_"));
});

test("generated Ed25519 keys sign and verify and depend on the seed", () => {
  const pair = generateEd25519KeyPair(seededRandom("k1"));
  const other = generateEd25519KeyPair(seededRandom("k2"));
  const message = Buffer.from("payload");
  const signature = sign(null, message, createPrivateKey(pair.privateKeyPem));
  assert.equal(pair.publicKey.length, 32);
  assert.equal(verify(null, message, createPublicKey(pair.publicKeyPem), signature), true);
  assert.equal(verify(null, message, createPublicKey(other.publicKeyPem), signature), false);
});

test("fixture composite public keys have the mldsa65-ed25519 length and depend on the seed", () => {
  const key = fixtureCompositePublicKey(seededRandom("c1"));
  assert.equal(Buffer.from(key, "base64url").length, 1984);
  assert.equal(key, fixtureCompositePublicKey(seededRandom("c1")));
  assert.notEqual(key, fixtureCompositePublicKey(seededRandom("c2")));
});

test("generated TOTP secrets are base32 and depend on the seed", () => {
  const secret = generateTotpSecret(seededRandom("t1"));
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.notEqual(secret, generateTotpSecret(seededRandom("t2")));
});
