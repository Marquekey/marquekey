import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { modeSchema } from "@marquekey/contracts/primitives";
import { pgTable, text } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  MODE_PATTERN,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  vendorRef,
} from "./columns.ts";
import { createTestDatabase } from "./testing/database.ts";
import { applyStatements, ddlFor } from "./testing/ddl.ts";
import { findSchemaViolations } from "./testing/schema-rules.ts";

const vendors = pgTable("vendors", { id: text("id").primaryKey(), createdAt: createdAt() });

const products = pgTable("products", { id: text("id").primaryKey(), vendorId: vendorRef() }, (t) => [
  tenantKey(t, t.vendorId),
  tenantFk([t.vendorId], [vendors.id]),
]);

const resellers = pgTable(
  "resellers",
  { id: text("id").primaryKey(), vendorId: vendorRef(), productId: productRef(), mode: modeColumn() },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    tenantKey(t, t.vendorId, t.mode),
    tenantKey(t, t.vendorId),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
  ],
);

const plans = pgTable(
  "plans",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    kind: text("kind").notNull(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    isOneOf(t.kind, ["license", "reseller"]),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
  ],
);

const licenses = pgTable(
  "licenses",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    planId: text("plan_id").notNull(),
    keyHash: sha256Hex("key_hash").notNull(),
    secretEnc: encrypted("secret_enc"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode),
    sha256HexCheck(t.keyHash),
    encryptedCheck(t.secretEnc),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
  ],
);

const HASH = "a".repeat(64);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("columns");
  sql = database.sql;
  await applyStatements(sql, await ddlFor({ vendors, products, resellers, plans, licenses }));
  await sql`insert into vendors (id) values ('ven_a'), ('ven_b')`;
  await sql`insert into products (id, vendor_id) values ('prd_a1', 'ven_a'), ('prd_a2', 'ven_a'), ('prd_b1', 'ven_b')`;
  await sql`insert into resellers (id, vendor_id, product_id, mode) values
    ('rsl_a1_live', 'ven_a', 'prd_a1', 'live'), ('rsl_a1_test', 'ven_a', 'prd_a1', 'test'),
    ('rsl_a2_live', 'ven_a', 'prd_a2', 'live'), ('rsl_b1_live', 'ven_b', 'prd_b1', 'live')`;
  await sql`insert into plans (id, vendor_id, product_id, mode, kind) values
    ('pln_a1_live', 'ven_a', 'prd_a1', 'live', 'license'), ('pln_a1_test', 'ven_a', 'prd_a1', 'test', 'license'),
    ('pln_a2_live', 'ven_a', 'prd_a2', 'live', 'license'), ('pln_b1_live', 'ven_b', 'prd_b1', 'live', 'license')`;
});

after(async () => {
  await database.drop();
});

type License = { id: string; vendor: string; product: string; mode: string; plan: string; reseller?: string };

async function insertLicense(license: License) {
  await sql`insert into licenses (id, vendor_id, product_id, mode, plan_id, reseller_id, key_hash)
    values (${license.id}, ${license.vendor}, ${license.product}, ${license.mode}, ${license.plan},
            ${license.reseller ?? null}, ${HASH})`;
}

async function rejection(run: () => Promise<unknown>): Promise<{ code: string; constraint: string }> {
  const error = await run().then(
    () => assert.fail("the insert should have been rejected"),
    (caught: unknown) => caught as { code: string; constraint_name: string },
  );
  return { code: error.code, constraint: error.constraint_name };
}

const LIVE_A1 = { vendor: "ven_a", product: "prd_a1", mode: "live" };

test("a live license of a product points to a live plan and reseller of the same product", async () => {
  await insertLicense({ id: "lic_ok", ...LIVE_A1, plan: "pln_a1_live", reseller: "rsl_a1_live" });
  await insertLicense({ id: "lic_ok_direct", ...LIVE_A1, plan: "pln_a1_live" });
  const [row] = await sql`select count(*)::int as count from licenses`;
  assert.equal(row?.count, 2);
});

test("a live license cannot point to a test plan", async () => {
  assert.deepEqual(await rejection(() => insertLicense({ id: "lic_1", ...LIVE_A1, plan: "pln_a1_test" })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
});

test("a license cannot point to the plan of another product of the same vendor", async () => {
  assert.deepEqual(await rejection(() => insertLicense({ id: "lic_2", ...LIVE_A1, plan: "pln_a2_live" })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
});

test("a license cannot point to the plan of another vendor", async () => {
  assert.deepEqual(await rejection(() => insertLicense({ id: "lic_3", ...LIVE_A1, plan: "pln_b1_live" })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
});

test("a license cannot claim the product of another vendor", async () => {
  const license = { id: "lic_4", vendor: "ven_a", product: "prd_b1", mode: "live", plan: "pln_b1_live" };
  assert.deepEqual(await rejection(() => insertLicense(license)), {
    code: "23503",
    constraint: "licenses_products_fk",
  });
});

test("a license cannot point to a reseller of another mode, product or vendor", async () => {
  for (const [id, reseller] of [
    ["lic_5", "rsl_a1_test"],
    ["lic_6", "rsl_a2_live"],
    ["lic_7", "rsl_b1_live"],
  ] as const) {
    assert.deepEqual(await rejection(() => insertLicense({ id, ...LIVE_A1, plan: "pln_a1_live", reseller })), {
      code: "23503",
      constraint: "licenses_resellers_fk",
    });
  }
});

test("a plan cannot point to a reseller of another mode", async () => {
  const insert = () => sql`insert into plans (id, vendor_id, product_id, mode, reseller_id, kind)
    values ('pln_x', 'ven_a', 'prd_a1', 'live', 'rsl_a1_test', 'license')`;
  assert.deepEqual(await rejection(insert), { code: "23503", constraint: "plans_resellers_fk" });
});

test("mode accepts test, live and extra environments and rejects anything else", async () => {
  await sql`insert into plans (id, vendor_id, product_id, mode, kind)
    values ('pln_env', 'ven_a', 'prd_a1', 'e_staging-2', 'license')`;
  for (const mode of ["prod", "e_", "e_Staging", `e_${"x".repeat(21)}`, "LIVE"]) {
    const insert = () => sql`insert into plans (id, vendor_id, product_id, mode, kind)
      values (${`pln_${mode}`}, 'ven_a', 'prd_a1', ${mode}, 'license')`;
    assert.deepEqual(await rejection(insert), { code: "23514", constraint: "plans_mode" });
  }
});

test("enum, hash and encrypted columns reject values outside their format", async () => {
  const badKind = () => sql`insert into plans (id, vendor_id, product_id, mode, kind)
    values ('pln_kind', 'ven_a', 'prd_a1', 'live', 'other')`;
  assert.deepEqual(await rejection(badKind), { code: "23514", constraint: "plans_kind_known" });
  const badHash = () => sql`insert into licenses (id, vendor_id, product_id, mode, plan_id, key_hash)
    values ('lic_hash', 'ven_a', 'prd_a1', 'live', 'pln_a1_live', ${"A".repeat(64)})`;
  assert.deepEqual(await rejection(badHash), { code: "23514", constraint: "licenses_key_hash_format" });
  const badSecret = () => sql`insert into licenses (id, vendor_id, product_id, mode, plan_id, key_hash, secret_enc)
    values ('lic_enc', 'ven_a', 'prd_a1', 'live', 'pln_a1_live', ${HASH}, 'plain')`;
  assert.deepEqual(await rejection(badSecret), { code: "23514", constraint: "licenses_secret_enc_format" });
  await sql`insert into licenses (id, vendor_id, product_id, mode, plan_id, key_hash, secret_enc) values
    ('lic_v1', 'ven_a', 'prd_a1', 'live', 'pln_a1_live', ${HASH}, 'v1.aXY.Y3Q'),
    ('lic_v2', 'ven_a', 'prd_a1', 'live', 'pln_a1_live', ${HASH}, 'v2.3.aXY.Y3Q')`;
});

test("the example model built with the helpers follows every schema rule", async () => {
  assert.deepEqual(
    await findSchemaViolations(sql, {
      secretColumns: { "licenses.key_hash": "hash", "licenses.secret_enc": "encrypted" },
      digestColumns: [],
    }),
    [],
  );
});

test("MODE_PATTERN and the modeSchema of contracts accept and reject the same modes", async () => {
  const samples = [
    "test",
    "live",
    "dev",
    "e_staging",
    "e_a",
    "e_eu-1",
    `e_${"a".repeat(20)}`,
    `e_${"a".repeat(21)}`,
    "e_",
    "e_Staging",
    "e_eu_1",
    "e_eu.1",
    "Test",
    " test",
    "test\n",
    "",
  ];
  for (const sample of samples) {
    const [row] = await sql<{ matches: boolean }[]>`select ${sample}::text ~ ${MODE_PATTERN} as matches`;
    const expected = modeSchema.safeParse(sample).success;
    assert.equal(row?.matches, expected, `postgres: ${JSON.stringify(sample)}`);
    assert.equal(new RegExp(MODE_PATTERN).test(sample), expected, `regexp: ${JSON.stringify(sample)}`);
  }
});
