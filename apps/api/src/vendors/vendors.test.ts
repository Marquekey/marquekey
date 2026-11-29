import { beforeEach, expect, test } from "bun:test";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { addHours } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { type TestBrowser, type TestPrincipal, type TestUser, totpCode, useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { insertVendorWithFreeSlug } from "./vendors.service.ts";

const harness = useHarness("vendors");
const random = seededRandom("vendors");
let counter = 0;

beforeEach(() => {
  harness.clock.set(new Date());
});

interface Listed {
  data: {
    id: string;
    membershipId: string;
    name: string;
    role: string;
    plan: string | null;
    blocksNewVendor: boolean;
    isCurrent: boolean;
  }[];
}

function contextOf(vendorId: string) {
  counter += 1;
  return createFixtureContext(harness.sql, { seed: `vendors:${counter}`, tenant: { vendorId, mode: "test" } });
}

async function signedIn(user: TestUser): Promise<TestBrowser> {
  const { browser, response } = await harness.signIn(user);
  expect(response.json).toEqual({ twoFactorRedirect: true });
  const verified = await browser.request("POST", "/v1/auth/two-factor/verify-totp", {
    code: await totpCode(user.totpSecret ?? "", harness.clock.now()),
  });
  expect(verified.status).toBe(200);
  return browser;
}

async function memberOfTwo() {
  const vendorA = fixtureId(random, "ven_");
  const vendorB = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId: vendorA, role: "owner", withTotp: true });
  await harness.createUser({ vendorId: vendorB, role: "owner" });
  const memberB = newId("mem_", harness.clock.now());
  await harness.db.insert(memberships).values({ id: memberB, vendorId: vendorB, userId: user.userId, role: "admin" });
  const customerA = await makeCustomer(contextOf(vendorA), { name: "Of A" });
  const customerB = await makeCustomer(contextOf(vendorB), { name: "Of B" });
  const browser = await signedIn(user);
  const select = async (membershipId: string) =>
    (await browser.request("POST", "/v1/sessions/select-vendor", { membershipId })).status;
  return { vendorA, vendorB, memberA: user.membershipId, memberB, user, customerA, customerB, browser, select };
}

test("outside cloud the vendors of the account answer 404", async () => {
  const user = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "owner", withTotp: true });
  const browser = await signedIn(user);
  expect((await browser.request("GET", "/v1/cloud/vendors")).status).toBe(404);
  const created = await browser.request("POST", "/v1/cloud/vendors", { name: "Second" });
  expect(created.status).toBe(404);
  expect(await harness.db.select().from(vendors).where(eq(vendors.name, "Second"))).toEqual([]);
});

test("a member of two vendors operates only the one selected in the session", async () => {
  const { vendorB, memberA, memberB, customerA, customerB, browser, select } = await memberOfTwo();
  const unselected = await browser.request("GET", "/v1/customers");
  expect(unselected.status).toBe(403);
  expect(
    ((await browser.request("GET", "/v1/me")).json as { session: { vendorId: string | null } }).session,
  ).toMatchObject({ vendorId: null });

  expect(await select(memberA)).toBe(200);
  expect((await browser.request("GET", `/v1/customers/${customerA.id}`)).status).toBe(200);
  const foreignRead = await browser.request("GET", `/v1/customers/${customerB.id}`);
  const missingRead = await browser.request("GET", `/v1/customers/${fixtureId(random, "cus_")}`);
  expect(foreignRead.status).toBe(404);
  expect(foreignRead.json).toEqual(missingRead.json);
  const foreignWrite = await browser.request("PATCH", `/v1/customers/${customerB.id}`, { name: "Taken" });
  expect(foreignWrite.status).toBe(404);
  const [untouched] = await harness.db.select().from(customers).where(eq(customers.id, customerB.id));
  expect(untouched?.name).toBe("Of B");
  const listed = (await browser.request("GET", "/v1/customers")).json as { data: { id: string }[] };
  expect(listed.data.map((customer) => customer.id)).toEqual([customerA.id]);

  expect(await select(memberB)).toBe(200);
  expect((await browser.request("GET", `/v1/customers/${customerB.id}`)).status).toBe(200);
  expect((await browser.request("GET", `/v1/customers/${customerA.id}`)).status).toBe(404);
  const me = (await browser.request("GET", "/v1/me")).json as { session: { vendorId: string } };
  expect(me.session.vendorId).toBe(vendorB);
});

test("a session selects only its own memberships of vendors that are not deleted", async () => {
  const { vendorA, vendorB, memberA, user, select } = await memberOfTwo();
  const outsider = fixtureId(random, "ven_");
  const stranger = await harness.createUser({ vendorId: outsider, role: "owner" });
  const colleague = await harness.createUser({ vendorId: vendorB, role: "developer" });
  for (const membershipId of [stranger.membershipId, colleague.membershipId, fixtureId(random, "mem_")]) {
    expect(await select(membershipId)).toBe(404);
  }
  await harness.db.update(vendors).set({ status: "deleted" }).where(eq(vendors.id, vendorA));
  expect(await select(memberA)).toBe(404);
  const bound = await harness.db
    .select({ vendorId: sessions.vendorId })
    .from(sessions)
    .where(eq(sessions.userId, user.userId));
  expect(bound.map((row) => row.vendorId)).toEqual([null]);
});

test("a member removed from the selected vendor loses access in the session at once", async () => {
  const { vendorA, memberA, user, browser, select } = await memberOfTwo();
  expect(await select(memberA)).toBe(200);
  await harness.db
    .delete(memberships)
    .where(and(eq(memberships.vendorId, vendorA), eq(memberships.userId, user.userId)));
  const response = await browser.request("GET", "/v1/customers");
  expect(response.status).toBe(403);
});

test("in cloud the account lists its vendors with the selected one and creates one Dev vendor", async () => {
  await seedProfile(harness.deps, "cloud");
  const { vendorA, vendorB, memberA, memberB, browser, select } = await memberOfTwo();
  expect(await select(memberB)).toBe(200);
  const listed = (await browser.request("GET", "/v1/cloud/vendors")).json as Listed;
  expect(
    listed.data.map(({ id, membershipId, role, plan, blocksNewVendor, isCurrent }) => ({
      id,
      membershipId,
      role,
      plan,
      blocksNewVendor,
      isCurrent,
    })),
  ).toEqual([
    { id: vendorA, membershipId: memberA, role: "owner", plan: null, blocksNewVendor: false, isCurrent: false },
    { id: vendorB, membershipId: memberB, role: "admin", plan: null, blocksNewVendor: false, isCurrent: true },
  ]);

  const created = await browser.request("POST", "/v1/cloud/vendors", { name: "Second Shop" });
  expect(created.status).toBe(200);
  const vendor = created.json as { id: string; membershipId: string; slug: string; plan: string; role: string };
  expect(vendor).toMatchObject({ slug: "second-shop", plan: "dev", role: "owner" });
  const [assigned] = await harness.db
    .select({ key: cloudPlans.key })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, vendor.id));
  expect(assigned?.key).toBe("dev");
  const [signedUp] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendor.id), eq(events.action, "vendor.signed_up")));
  expect(signedUp).toBeDefined();

  const again = await browser.request("POST", "/v1/cloud/vendors", { name: "Third Shop" });
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "free_vendor_limit" });

  const after = (await browser.request("GET", "/v1/cloud/vendors")).json as Listed;
  expect(after.data.map((item) => item.id).sort()).toEqual([vendorA, vendorB, vendor.id].sort());
  expect(after.data.filter((item) => item.blocksNewVendor).map((item) => item.id)).toEqual([vendor.id]);
  await harness.db.update(vendors).set({ status: "deleting" }).where(eq(vendors.id, vendor.id));
  const deleting = (await browser.request("GET", "/v1/cloud/vendors")).json as Listed;
  expect(deleting.data.some((item) => item.blocksNewVendor)).toBe(false);
  await harness.db.update(vendors).set({ status: "active" }).where(eq(vendors.id, vendor.id));
  expect(await select(vendor.membershipId)).toBe(200);
  const products = (await browser.request("GET", "/v1/products")).json as { data: unknown[] };
  expect(products.data).toHaveLength(1);
});

test("a CLI credential cannot select another vendor", async () => {
  const { user, memberB } = await memberOfTwo();
  const cli: TestPrincipal = {
    vendorId: fixtureId(random, "ven_"),
    mode: "test",
    resellerId: null,
    credential: "cli",
    userId: user.userId,
  };
  const response = await harness.request(cli, "POST", "/v1/sessions/select-vendor", { membershipId: memberB });
  expect(response.status).toBe(401);
  expect(response.json).toMatchObject({ code: "panel_session_required" });
});

async function ownedVendor() {
  const vendorId = fixtureId(random, "ven_");
  const owner = await harness.createUser({ vendorId, role: "owner" });
  const developer = await harness.createUser({ vendorId, role: "developer" });
  const admin = await harness.createUser({ vendorId, role: "admin" });
  const as = (user: TestUser, extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    userId: user.userId,
    ...extra,
  });
  return { vendorId, owner, developer, admin, as };
}

async function roleOf(vendorId: string, userId: string) {
  const [row] = await harness.db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, userId)));
  return row?.role;
}

test("the owner gives the vendor to a member and stays as admin", async () => {
  const { vendorId, owner, developer, as } = await ownedVendor();
  const response = await harness.request(as(owner), "POST", `/v1/users/${developer.membershipId}/transfer-ownership`);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ userId: developer.userId, role: "owner" });
  expect(await roleOf(vendorId, developer.userId)).toBe("owner");
  expect(await roleOf(vendorId, owner.userId)).toBe("admin");
  const changes = await harness.db
    .select({ data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "user.role_changed")));
  expect(changes.map(({ data }) => data)).toHaveLength(2);
  expect(changes.map(({ data }) => data)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ userId: developer.userId, from: "developer", to: "owner" }),
      expect.objectContaining({ userId: owner.userId, from: "owner", to: "admin" }),
    ]),
  );
});

test("transferring the ownership needs a recent confirmation of the owner", async () => {
  const { vendorId, owner, developer, as } = await ownedVendor();
  const stale = as(owner, { authenticatedAt: addHours(harness.clock.now(), -2) });
  const response = await harness.request(stale, "POST", `/v1/users/${developer.membershipId}/transfer-ownership`);
  expect(response.status).toBe(403);
  expect(response.json).toMatchObject({ code: "reauth_required" });
  expect(await roleOf(vendorId, owner.userId)).toBe("owner");
  expect(await roleOf(vendorId, developer.userId)).toBe("developer");
});

test("only an owner transfers the ownership, and only to a member of the same vendor", async () => {
  const { vendorId, owner, developer, admin, as } = await ownedVendor();
  const byAdmin = await harness.request(as(admin), "POST", `/v1/users/${developer.membershipId}/transfer-ownership`);
  expect(byAdmin.status).toBe(403);
  expect(await roleOf(vendorId, developer.userId)).toBe("developer");

  const other = await ownedVendor();
  const foreign = await harness.request(
    as(owner),
    "POST",
    `/v1/users/${other.developer.membershipId}/transfer-ownership`,
  );
  expect(foreign.status).toBe(404);
  expect(await roleOf(other.vendorId, other.developer.userId)).toBe("developer");

  const toSelf = await harness.request(as(owner), "POST", `/v1/users/${owner.membershipId}/transfer-ownership`);
  expect(toSelf.status).toBe(403);
  expect(await roleOf(vendorId, owner.userId)).toBe("owner");
});

test("a new vendor never takes a reserved slug or the label of the host of the instance", async () => {
  const slugs = await harness.db.transaction(async (tx) => {
    const created: string[] = [];
    for (const name of ["WWW", "Api", "app", "Status", "Docs", "localhost", "Docs"]) {
      created.push((await insertVendorWithFreeSlug(harness.deps, tx, { name, at: harness.clock.now() })).slug);
    }
    return created;
  });
  expect(slugs).toEqual(["www-2", "api-2", "app-2", "status-2", "docs-2", "localhost-2", "docs-3"]);
});
