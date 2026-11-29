import { beforeEach, expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { totpCode, useHarness } from "../../infra/testing.ts";
import { withLicense } from "../../licenses/testing/licenses.fixtures.ts";

const harness = useHarness("resellers_access");
const random = seededRandom("resellers-access");

beforeEach(() => {
  harness.clock.set(new Date());
});

async function tenantReseller(slug: string) {
  const setup = await withLicense(harness);
  const created = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug,
    name: slug,
    topology: "tenant",
    contactEmail: `${slug}@partner.example`,
    ceiling: { features: ["*"], limits: {}, mac: 10 },
  });
  expect(created.status).toBe(201);
  return { vendorId: setup.scope.vendorId, resellerId: (created.json as { id: string }).id };
}

interface Me {
  session: { vendorId: string | null };
  vendors: { membershipId: string; id: string; resellerId: string | null }[];
}

test("a person in resellers of two vendors picks each one from the vendor switcher", async () => {
  const user = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "viewer", withTotp: true });
  const { browser } = await harness.signIn(user);
  const verified = await browser.request("POST", "/v1/auth/two-factor/verify-totp", {
    code: await totpCode(user.totpSecret ?? "", harness.clock.now()),
  });
  expect(verified.status).toBe(200);
  const one = await tenantReseller("switch-one");
  const two = await tenantReseller("switch-two");
  await harness.db.delete(memberships).where(eq(memberships.userId, user.userId));
  await harness.db.update(sessions).set({ vendorId: null }).where(eq(sessions.userId, user.userId));
  await harness.db.insert(resellerMembers).values([
    { vendorId: one.vendorId, resellerId: one.resellerId, userId: user.userId, role: "reseller_admin" },
    { vendorId: two.vendorId, resellerId: two.resellerId, userId: user.userId, role: "reseller_admin" },
  ]);
  const resellerOf = async () => {
    const response = await browser.request("POST", "/v1/customers", { name: "Switcher" }, { "marquekey-mode": "test" });
    if (response.status !== 201) {
      return response.status;
    }
    const [row] = await harness.db
      .select({ vendorId: customers.vendorId, resellerId: customers.resellerId })
      .from(customers)
      .where(eq(customers.id, (response.json as { id: string }).id));
    return row;
  };
  expect(await resellerOf()).toBe(403);
  const me = (await browser.request("GET", "/v1/me")).json as Me;
  expect(me.session.vendorId).toBeNull();
  expect(me.vendors.map((vendor) => vendor.resellerId).toSorted()).toEqual([one.resellerId, two.resellerId].toSorted());
  for (const target of [two, one]) {
    const entry = me.vendors.find((vendor) => vendor.id === target.vendorId);
    const selected = await browser.request("POST", "/v1/sessions/select-vendor", { membershipId: entry?.membershipId });
    expect([selected.status, selected.json]).toEqual([200, { vendorId: target.vendorId }]);
    expect(await resellerOf()).toEqual(target);
  }
  const foreign = await browser.request("POST", "/v1/sessions/select-vendor", {
    membershipId: "rsl_01JB7QRESE11ER0000000009",
  });
  expect(foreign.status).toBe(404);
});
