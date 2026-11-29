import { afterAll, beforeAll, expect, test } from "bun:test";
import { makeRelay } from "./testing/airgap.factory.ts";
import { createTestDatabase, migrateForTests } from "./testing/database.ts";
import {
  createFixtureContext,
  fixtureCompositePublicKey,
  fixtureId,
  seededRandom,
  type Tenant,
} from "./testing/fixtures.ts";
import { pgFailure } from "./testing/pg-errors.ts";
import { makeProduct } from "./testing/products.factory.ts";
import { makeVendor } from "./testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;

function tenantOf(seed: string): Tenant {
  const random = seededRandom(seed);
  return { vendorId: fixtureId(random, "ven_"), productId: fixtureId(random, "prod_"), mode: "test", resellerId: null };
}

const vendorA = tenantOf("tenant-keys:a");
const vendorB = tenantOf("tenant-keys:b");
const contextOf = (tenant: Tenant, seed: string) => createFixtureContext(database.sql, { seed, tenant });

beforeAll(async () => {
  database = await createTestDatabase("tenant_keys");
  await migrateForTests(database.url);
  for (const tenant of [vendorA, vendorB]) {
    await makeVendor(contextOf(tenant, `vendor:${tenant.vendorId}`));
    await makeProduct(contextOf(tenant, `product:${tenant.vendorId}`));
  }
}, 120_000);

afterAll(async () => {
  await database?.drop();
}, 60_000);

test("the same relay key registers in two vendors and stays unique inside one product and mode", async () => {
  const sharedKey = fixtureCompositePublicKey(seededRandom("tenant-keys:relay"));
  await makeRelay(contextOf(vendorB, "relay:b"), { publicKey: sharedKey });
  expect(await pgFailure(makeRelay(contextOf(vendorA, "relay:a"), { publicKey: sharedKey }))).toBeUndefined();
  const repeated = await pgFailure(makeRelay(contextOf(vendorA, "relay:a2"), { publicKey: sharedKey }));
  expect(repeated).toEqual({ code: "23505", constraint: "relays_kid" });
});
