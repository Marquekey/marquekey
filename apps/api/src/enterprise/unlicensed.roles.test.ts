import { afterEach, expect, test } from "bun:test";
import { productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { memberships } from "@marquekey/db/members";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import type { Role } from "@marquekey/platform/roles";
import { count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { codeOf, endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_roles");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-roles");
let tenants = 0;

afterEach(lab.reset);

async function tenant() {
  tenants += 1;
  const vendorId = fixtureId(random, "ven_");
  const products: string[] = [];
  for (const slot of [0, 1]) {
    const productId = fixtureId(random, "prod_");
    const ctx = createFixtureContext(harness.sql, {
      seed: `unl-roles:${tenants}:${slot}`,
      tenant: { vendorId, productId, mode: "test", resellerId: null },
    });
    await makeVendor(ctx);
    await makeProduct(ctx);
    products.push(productId);
  }
  const [productA = "", productB = ""] = products;
  const admin: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "admin" };
  const member = async (role: Role) => {
    const user = await harness.createUser({ vendorId, role });
    return {
      userId: user.userId,
      principal: { vendorId, mode: "test", resellerId: null, role, userId: user.userId } as TestPrincipal,
    };
  };
  return { vendorId, productA, productB, admin, member };
}

const grant = (subjectId: string, productId: string, extra: object) => ({
  subjectKind: "user",
  subjectId,
  productId,
  ...extra,
});

const ids = (body: unknown) => ((body as { data: { id: string }[] }).data ?? []).map((row) => row.id).sort();

const counts = async (vendorId: string) => ({
  grants: (
    await harness.db.select({ n: count() }).from(productRoleGrants).where(eq(productRoleGrants.vendorId, vendorId))
  )[0]?.n,
  roles: (
    await harness.db.select({ n: count() }).from(roleDefinitions).where(eq(roleDefinitions.vendorId, vendorId))
  )[0]?.n,
  members: (await harness.db.select({ n: count() }).from(memberships).where(eq(memberships.vendorId, vendorId)))[0]?.n,
});

const rename = (request: typeof harness.request, principal: TestPrincipal, productId: string) =>
  request(principal, "PATCH", `/v1/products/${productId}`, { name: "Renamed" });

test("existing grants keep cutting the vendor role without auth.productRoles: a member with only grants never gets the full vendor role", async () => {
  const { vendorId, productA, productB, admin, member } = await tenant();
  const restricted = await member("none");
  await harness.request(admin, "POST", "/v1/product-grants", grant(restricted.userId, productA, { role: "admin" }));
  const narrowed = await member("admin");
  await harness.request(admin, "POST", "/v1/product-grants", grant(narrowed.userId, productA, { role: "viewer" }));
  const before = await counts(vendorId);
  const { app } = await lab.lock();
  expect((await app.request(restricted.principal, "GET", "/v1/products")).status).toBe(200);
  const listed = await app.request(restricted.principal, "GET", "/v1/products");
  expect(ids(listed.json)).toEqual([productA]);
  expect((await app.request(restricted.principal, "GET", `/v1/products/${productB}`)).status).toBe(404);
  expect((await rename(app.request, restricted.principal, productA)).status).toBe(200);
  expect((await rename(app.request, restricted.principal, productB)).status).toBe(403);
  expect(codeOf(await rename(app.request, narrowed.principal, productA))).toBe("catalog_requires_live");
  expect((await rename(app.request, narrowed.principal, productB)).status).toBe(200);
  expect(await counts(vendorId)).toEqual(before);
});

test("a grant that widens still applies without auth.productRoles, only on its product", async () => {
  const { productA, productB, admin, member } = await tenant();
  const widened = await member("viewer");
  await harness.request(admin, "POST", "/v1/product-grants", grant(widened.userId, productA, { role: "admin" }));
  const { app } = await lab.lock();
  expect((await rename(app.request, widened.principal, productA)).status).toBe(200);
  expect(codeOf(await rename(app.request, widened.principal, productB))).toBe("catalog_requires_live");
});

test("a custom role keeps its subset without auth.productRoles", async () => {
  const { vendorId, productA, productB, admin, member } = await tenant();
  const restricted = await member("none");
  const role = await harness.request(admin, "POST", "/v1/roles", {
    name: "Product reader",
    permissions: { "products:manage": "read" },
  });
  const roleId = (role.json as { id: string }).id;
  await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(restricted.userId, productA, { customRoleId: roleId }),
  );
  const before = await counts(vendorId);
  const { app } = await lab.lock();
  const listed = await app.request(restricted.principal, "GET", "/v1/products");
  expect(ids(listed.json)).toEqual([productA]);
  expect((await rename(app.request, restricted.principal, productA)).status).toBe(403);
  expect((await app.request(restricted.principal, "GET", `/v1/products/${productB}`)).status).toBe(404);
  expect(await counts(vendorId)).toEqual(before);
});

test("creating or editing grants and custom roles is closed without auth.productRoles", async () => {
  const { vendorId, productA, admin, member } = await tenant();
  const target = await member("none");
  const role = await harness.request(admin, "POST", "/v1/roles", {
    name: "Operator",
    permissions: { "customers:manage": "read" },
  });
  const roleId = (role.json as { id: string }).id;
  await harness.request(admin, "POST", "/v1/product-grants", grant(target.userId, productA, { role: "viewer" }));
  const before = await counts(vendorId);
  const { app } = await lab.lock();
  expectNotLicensed(
    await app.request(admin, "POST", "/v1/roles", { name: "Later", permissions: { "customers:manage": "read" } }),
    "auth.productRoles",
  );
  expectNotLicensed(await app.request(admin, "PATCH", `/v1/roles/${roleId}`, { name: "Renamed" }));
  expectNotLicensed(
    await app.request(admin, "POST", "/v1/product-grants", grant(target.userId, productA, { role: "sales" })),
  );
  expect((await app.request(admin, "GET", "/v1/product-grants")).status).toBe(200);
  expect(await counts(vendorId)).toEqual(before);
});

test("assigning none to a vendor member is closed without auth.productRoles", async () => {
  const { vendorId, admin, member } = await tenant();
  const someone = await member("viewer");
  const { app } = await lab.lock();
  const listed = await app.request(admin, "GET", "/v1/users");
  const row = (listed.json as { data: { id: string; userId: string }[] }).data.find(
    (user) => user.userId === someone.userId,
  );
  const before = await counts(vendorId);
  expectNotLicensed(await app.request(admin, "PATCH", `/v1/users/${row?.id}`, { role: "none" }));
  expect(await counts(vendorId)).toEqual(before);
});

test("removing a grant, archiving a role and removing a user stay allowed without auth.productRoles", async () => {
  const { vendorId, productA, admin, member } = await tenant();
  const target = await member("none");
  const leaving = await member("viewer");
  const created = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(target.userId, productA, { role: "viewer" }),
  );
  const role = await harness.request(admin, "POST", "/v1/roles", {
    name: "Temp",
    permissions: { "customers:manage": "read" },
  });
  const before = await counts(vendorId);
  const { app } = await lab.lock();
  const grantId = (created.json as { id: string }).id;
  expect((await app.request(admin, "DELETE", `/v1/product-grants/${grantId}`)).status).toBe(200);
  expect((await app.request(admin, "POST", `/v1/roles/${(role.json as { id: string }).id}/archive`)).status).toBe(200);
  const listed = await app.request(admin, "GET", "/v1/users");
  const row = (listed.json as { data: { id: string; userId: string }[] }).data.find(
    (user) => user.userId === leaving.userId,
  );
  expect((await app.request(admin, "DELETE", `/v1/users/${row?.id}`)).status).toBe(200);
  const after = await counts(vendorId);
  expect(after.grants).toBe((before.grants ?? 0) - 1);
  expect(after.roles).toBe(before.roles);
  expect(after.members).toBe((before.members ?? 0) - 1);
});

test("an end customer instance keeps refreshing without auth.productRoles", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const { app } = await lab.lock();
  await customer.refresh(app.request);
});
