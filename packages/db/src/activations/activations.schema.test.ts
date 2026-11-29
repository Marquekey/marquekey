import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { getTableColumns } from "drizzle-orm";
import type { Sql } from "postgres";
import { ACTIVATION_COLUMNS } from "../schema.exceptions.ts";
import { makeActivation } from "../testing/activations.factory.ts";
import { makeCustomer } from "../testing/customers.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, withMode } from "../testing/fixtures.ts";
import { makeLicense } from "../testing/licenses.factory.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makePlan } from "../testing/plans.factory.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";
import { activations } from "./activations.schema.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("activations");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function licensed() {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  return { ctx, license };
}

test("activations has exactly the closed column list of spec 01, 6.4", async () => {
  const rows = await sql<{ name: string }[]>`select column_name::text as name from information_schema.columns
    where table_schema = 'public' and table_name = 'activations'`;
  const expected = [...ACTIVATION_COLUMNS].sort();
  assert.deepEqual(rows.map((row) => row.name).sort(), expected);
  assert.deepEqual(
    Object.values(getTableColumns(activations))
      .map((column) => column.name)
      .sort(),
    expected,
  );
});

test("an activation in live mode of a test license fails on the license foreign key", async () => {
  const { ctx, license } = await licensed();
  assert.deepEqual(await pgFailure(makeActivation(withMode(ctx, "live"), { license })), {
    code: "23503",
    constraint: "activations_licenses_fk",
  });
});

test("an instance has one activation that is not deactivated per license", async () => {
  const { ctx, license } = await licensed();
  const first = await makeActivation(ctx, { license });
  assert.deepEqual(await pgFailure(makeActivation(ctx, { license, instanceJkt: first.instanceJkt })), {
    code: "23505",
    constraint: "activations_one_live_per_instance",
  });
  await sql`update activations set status = 'deactivated', deactivated_at = now() where id = ${first.id}`;
  const again = await makeActivation(ctx, { license, instanceJkt: first.instanceJkt });
  assert.equal(again.instanceJkt, first.instanceJkt);
});

test("a released slot belongs only to a deactivated activation", async () => {
  const { ctx, license } = await licensed();
  assert.deepEqual(await pgFailure(makeActivation(ctx, { license, slotReleasedAt: new Date() })), {
    code: "23514",
    constraint: "activations_slot_released",
  });
});
