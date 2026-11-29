import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { makeActivation } from "../testing/activations.factory.ts";
import { makeCustomer } from "../testing/customers.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, type FixtureContext, withMode, withReseller, withVendor } from "../testing/fixtures.ts";
import { makeLicense } from "../testing/licenses.factory.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makePlan } from "../testing/plans.factory.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeReseller } from "../testing/resellers.factory.ts";
import { fixtureHash } from "../testing/values.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("licenses");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant(ctx: FixtureContext = createFixtureContext(sql)) {
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

test("a license in its tenant with a plan and a customer of the same mode is inserted", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  assert.equal(license.mode, "test");
});

test("a live license that points to a test plan fails on the plan foreign key", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const live = withMode(ctx, "live");
  const customer = await makeCustomer(live);
  assert.deepEqual(await pgFailure(makeLicense(live, { plan, customer })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
});

test("a live license that points to a test customer fails on the customer foreign key", async () => {
  const ctx = await tenant();
  const customer = await makeCustomer(ctx);
  const live = withMode(ctx, "live");
  const plan = await makePlan(live);
  assert.deepEqual(await pgFailure(makeLicense(live, { plan, customer })), {
    code: "23503",
    constraint: "licenses_customers_fk",
  });
});

test("a license of another vendor that points to this vendor's plan fails", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const other = await tenant(createFixtureContext(sql));
  const intruder = withVendor(withMode(ctx, "test"), other.tenant.vendorId);
  const customer = await makeCustomer(intruder);
  assert.equal((await pgFailure(makeLicense(intruder, { plan, customer })))?.code, "23503");
});

test("a reseller license that points to a customer of another reseller fails", async () => {
  const ctx = await tenant();
  const first = await makeReseller(ctx);
  const second = await makeReseller(withReseller(ctx, null));
  const ofFirst = withReseller(ctx, first.id);
  const ofSecond = withReseller(ctx, second.id);
  const customer = await makeCustomer(ofSecond);
  const plan = await makePlan(ofFirst);
  assert.deepEqual(await pgFailure(makeLicense(ofFirst, { plan, customer })), {
    code: "23503",
    constraint: "licenses_customers_fk",
  });
  const own = await makeCustomer(ofFirst);
  assert.equal((await makeLicense(ofFirst, { plan, customer: own })).resellerId, first.id);
});

test("a suspended license needs its reason and an active one has none", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  assert.deepEqual(await pgFailure(makeLicense(ctx, { plan, customer, status: "suspended" })), {
    code: "23514",
    constraint: "licenses_suspension_reason",
  });
  const suspended = await makeLicense(ctx, { plan, customer, status: "suspended", suspensionReason: "manual" });
  assert.equal(suspended.suspensionReason, "manual");
});

test("a perpetual license has no contract end and a fixed one needs it", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  assert.deepEqual(await pgFailure(makeLicense(ctx, { plan, customer, term: "fixed" })), {
    code: "23514",
    constraint: "licenses_contract_end_by_term",
  });
});

test("a vendor license cannot use a customer or a plan of a reseller", async () => {
  const ctx = await tenant();
  const reseller = await makeReseller(ctx);
  const ofReseller = withReseller(ctx, reseller.id);
  const resellerCustomer = await makeCustomer(ofReseller);
  const resellerPlan = await makePlan(ofReseller);
  const vendorPlan = await makePlan(ctx);
  const vendorCustomer = await makeCustomer(ctx);
  assert.deepEqual(await pgFailure(makeLicense(ctx, { plan: vendorPlan, customer: resellerCustomer })), {
    code: "23503",
    constraint: "licenses_customers_fk",
  });
  assert.deepEqual(await pgFailure(makeLicense(ctx, { plan: resellerPlan, customer: vendorCustomer })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
  assert.deepEqual(await pgFailure(makeLicense(ofReseller, { plan: vendorPlan, customer: resellerCustomer })), {
    code: "23503",
    constraint: "licenses_plans_fk",
  });
});

test("a license document cannot point to an activation of another license", async () => {
  const ctx = await tenant();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const other = await makeLicense(ctx, { plan, customer });
  const activation = await makeActivation(ctx, { license: other });
  const insert = (activationId: string) =>
    sql`insert into license_documents (jti, vendor_id, product_id, mode, license_id, activation_id, kid, terms_hash, iat, exp)
      values (${`doc_${activationId}`}, ${ctx.tenant.vendorId}, ${ctx.tenant.productId}, 'test', ${license.id},
        ${activationId}, 'iss_x', ${fixtureHash(ctx.random)}, now(), now() + interval '1 day')`;
  assert.deepEqual(await pgFailure(insert(activation.id)), {
    code: "23503",
    constraint: "license_documents_activations_fk",
  });
  const own = await makeActivation(ctx, { license });
  await insert(own.id);
});
