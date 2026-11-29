import { afterAll, beforeEach, expect, test } from "bun:test";
import { apiKeys } from "@marquekey/db/api-keys";
import { productRoleGrants } from "@marquekey/db/enterprise/roles";
import { scimUsers } from "@marquekey/db/enterprise/scim";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { makeApiKey } from "@marquekey/db/testing/api-keys.factory";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeProductRoleGrant } from "@marquekey/db/testing/roles.factory";
import { accounts, users } from "@marquekey/db/users";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../../infra/testing.ts";
import type { MarquekeyIssuer } from "../../license/license.test-lab.ts";
import { createSsoWorld, type SsoWorld } from "../sso/test/sso.test-lab.ts";
import {
  createScimLab,
  lockedWorld,
  type ScimErrorView,
  type ScimListView,
  type ScimUserView,
  scimRequest,
  USER_SCHEMA,
} from "./test/scim.test-lab.ts";

const harness = useHarness("scim_users");
let world: SsoWorld;
const issuers: MarquekeyIssuer[] = [];

afterAll(async () => {
  await Promise.all(issuers.splice(0).map((issuer) => issuer.close()));
});

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

async function userOf(email: string) {
  const [row] = await harness.db.select().from(users).where(eq(users.email, email));
  return row;
}

async function memberOf(vendorId: string, email: string) {
  const user = await userOf(email);
  const [row] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, user?.id ?? "")));
  return row;
}

test("POST /Users creates a verified user without a password, provisioned by the connection, as a viewer", async () => {
  const lab = await createScimLab(harness, world, { slug: "create" });
  const response = await lab.scim<ScimUserView>("POST", "/Users", {
    body: {
      schemas: [USER_SCHEMA],
      userName: "Ana@Create.test",
      externalId: "idp-ana",
      name: { givenName: "Ana", familyName: "Lopez" },
    },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  expect(response.headers.get("content-type")).toBe("application/scim+json");
  expect(response.headers.get("location")).toBe(response.body.meta.location);
  expect(response.body).toMatchObject({
    userName: "ana@create.test",
    externalId: "idp-ana",
    displayName: "Ana Lopez",
    active: true,
  });
  const user = await userOf("ana@create.test");
  expect(user?.emailVerified).toBe(true);
  expect(user?.provisionedByConnectionId).toBe(lab.connection.id);
  expect(
    await harness.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, user?.id ?? "")),
  ).toHaveLength(0);
  expect((await memberOf(lab.vendorId, "ana@create.test"))?.role).toBe("viewer");
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.user_provisioned")));
  expect(event?.actorType).toBe("system");
  expect(event?.data).toMatchObject({ scimUserId: response.body.id, action: "created" });

  const inactive = await lab.provision("bruno@create.test", { active: false });
  expect(inactive.active).toBe(false);
  expect(await memberOf(lab.vendorId, "bruno@create.test")).toBeUndefined();
});

test("an email outside the domains or not an email answers 400, and a provisioned person, the owner or a taken externalId 409", async () => {
  const lab = await createScimLab(harness, world, { slug: "rules" });
  const outside = await lab.scim<ScimErrorView>("POST", "/Users", {
    body: { schemas: [USER_SCHEMA], userName: "x@elsewhere.test" },
  });
  expect([outside.status, outside.body.scimType]).toEqual([400, "invalidValue"]);
  const garbage = await lab.scim<ScimErrorView>("POST", "/Users", {
    body: { schemas: [USER_SCHEMA], userName: "not-an-email" },
  });
  expect(garbage.status).toBe(400);
  await lab.provision("ana@rules.test", { externalId: "same" });
  const twice = await lab.scim<ScimErrorView>("POST", "/Users", {
    body: { schemas: [USER_SCHEMA], userName: "ana@rules.test" },
  });
  expect([twice.status, twice.body.scimType]).toEqual([409, "uniqueness"]);
  const taken = await lab.scim<ScimErrorView>("POST", "/Users", {
    body: { schemas: [USER_SCHEMA], userName: "bia@rules.test", externalId: "same" },
  });
  expect([taken.status, taken.body.scimType]).toEqual([409, "uniqueness"]);
  const owner = await harness.db.select().from(users).where(eq(users.id, lab.owner.userId));
  await harness.db
    .update(users)
    .set({ email: "owner@rules.test" })
    .where(eq(users.id, owner[0]?.id ?? ""));
  const asOwner = await lab.scim<ScimErrorView>("POST", "/Users", {
    body: { schemas: [USER_SCHEMA], userName: "owner@rules.test" },
  });
  expect([asOwner.status, asOwner.body.scimType]).toEqual([409, "mutability"]);
});

test("GET /Users filters by userName, externalId and emails.value, pages with startIndex and count, and rejects other filters", async () => {
  const lab = await createScimLab(harness, world, { slug: "filters" });
  for (const name of ["ana", "bruno", "carla"]) {
    await lab.provision(`${name}@filters.test`, { externalId: `ext-${name}` });
  }
  const find = (filter: string) =>
    lab.scim<ScimListView<ScimUserView>>("GET", `/Users?filter=${encodeURIComponent(filter)}`);
  expect((await find('userName eq "BRUNO@filters.test"')).body.Resources.map((user) => user.userName)).toEqual([
    "bruno@filters.test",
  ]);
  expect((await find('externalId eq "ext-carla"')).body.totalResults).toBe(1);
  expect((await find('emails.value eq "ana@filters.test"')).body.totalResults).toBe(1);
  expect((await find('userName eq "nobody@filters.test"')).body).toMatchObject({ totalResults: 0, Resources: [] });
  const page = await lab.scim<ScimListView<ScimUserView>>("GET", "/Users?startIndex=2&count=1");
  expect(page.body).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
  const seen = new Set<string>();
  for (const startIndex of [1, 2, 3]) {
    const one = await lab.scim<ScimListView<ScimUserView>>("GET", `/Users?startIndex=${startIndex}&count=1`);
    seen.add(one.body.Resources[0]?.userName ?? "");
  }
  expect([...seen].sort()).toEqual(["ana@filters.test", "bruno@filters.test", "carla@filters.test"]);
  const invalid = await lab.scim<ScimErrorView>("GET", `/Users?filter=${encodeURIComponent('title eq "x"')}`);
  expect([invalid.status, invalid.body.scimType]).toEqual([400, "invalidFilter"]);
  expect((await lab.scim("GET", "/Users/scimu_01J0000000000000000000000")).status).toBe(404);
});

test("an unverified account loses its credentials when SCIM provisions it and becomes the account of the connection", async () => {
  const lab = await createScimLab(harness, world, { slug: "takeover" });
  await harness.db.insert(users).values({
    id: "usr_01J0000000000000000000TAKE",
    name: "Squatter",
    email: "ana@takeover.test",
    emailVerified: false,
  });
  await harness.db.insert(accounts).values({
    id: "lgn_01J0000000000000000000TAKE",
    accountId: "usr_01J0000000000000000000TAKE",
    providerId: "credential",
    userId: "usr_01J0000000000000000000TAKE",
    password: "hash",
  });
  const created = await lab.provision("ana@takeover.test", { displayName: "Ana" });
  const user = await userOf("ana@takeover.test");
  expect(user).toMatchObject({ id: "usr_01J0000000000000000000TAKE", emailVerified: true, name: "Ana" });
  expect(user?.provisionedByConnectionId).toBe(lab.connection.id);
  expect(
    await harness.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, user?.id ?? "")),
  ).toHaveLength(0);
  expect(created.active).toBe(true);
});

test("a manual member of the domains is adopted by the first POST and keeps their role; the owner never is", async () => {
  const lab = await createScimLab(harness, world, { slug: "adopt" });
  const dev = await lab.member("developer");
  await harness.db.update(users).set({ email: "dev@adopt.test" }).where(eq(users.id, dev.user.userId));
  const adopted = await lab.provision("dev@adopt.test");
  expect(adopted.active).toBe(true);
  expect((await memberOf(lab.vendorId, "dev@adopt.test"))?.role).toBe("developer");
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.user_provisioned")));
  expect(event?.data).toMatchObject({ action: "adopted" });
  const off = await lab.patch(adopted.id, [{ op: "replace", path: "active", value: false }]);
  expect(off.status).toBe(200);
  expect(await memberOf(lab.vendorId, "dev@adopt.test")).toBeUndefined();
});

test("active false removes the access in the next request, revokes keys and grants, touches no other vendor; active true restores a viewer", async () => {
  const lab = await createScimLab(harness, world, { slug: "offboard" });
  const elsewhere = await createScimLab(harness, world, { slug: "offboard-other" });
  const ana = await lab.provision("ana@offboard.test");
  const user = await userOf("ana@offboard.test");
  const userId = user?.id ?? "";
  await harness.db.insert(memberships).values({
    id: "mem_01J0000000000000000000ELSE",
    vendorId: elsewhere.vendorId,
    userId,
    role: "viewer",
  });
  const browser = await world.signedIn({ ...lab.ownerPrincipal, role: "viewer" }, { userId });
  const read = () => browser.request("GET", "/v1/products", { headers: { "marquekey-mode": "test" } });
  expect((await read()).status).toBe(200);
  const ctx = createFixtureContext(harness.sql, {
    seed: "scim:offboard",
    tenant: { vendorId: lab.vendorId, productId: "prod_01J00000000000000000000000", mode: "test", resellerId: null },
  });
  const product = await makeProduct(ctx);
  const key = await makeApiKey(ctx, { createdBy: userId });
  await makeProductRoleGrant(ctx, { productId: product.id, subjectKind: "user", subjectId: userId, createdBy: userId });

  const off = await lab.patch(ana.id, [{ op: "replace", path: "active", value: false }]);
  expect(off.status, JSON.stringify(off.body)).toBe(200);
  expect(off.body.active).toBe(false);
  expect([401, 403]).toContain((await read()).status);
  expect(await memberOf(lab.vendorId, "ana@offboard.test")).toBeUndefined();
  expect((await harness.db.select().from(apiKeys).where(eq(apiKeys.id, key.id)))[0]?.revokedAt).not.toBeNull();
  expect(await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, userId))).toHaveLength(
    0,
  );
  expect(await harness.db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
  const [other] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, elsewhere.vendorId), eq(memberships.userId, userId)));
  expect(other?.role).toBe("viewer");
  const [deprovisioned] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.user_deprovisioned")));
  expect(deprovisioned?.data).toMatchObject({ action: "deactivated", scimUserId: ana.id, apiKeys: 1, grants: 1 });
  expect((await lab.scim<ScimUserView>("GET", `/Users/${ana.id}`)).body.active).toBe(false);

  const on = await lab.patch(ana.id, [{ op: "replace", path: "active", value: "True" }]);
  expect(on.status).toBe(200);
  expect(on.body.active).toBe(true);
  expect((await memberOf(lab.vendorId, "ana@offboard.test"))?.role).toBe("viewer");
});

test("a user deactivated by SCIM cannot sign in again by SSO until SCIM reactivates them", async () => {
  const lab = await createScimLab(harness, world, { slug: "reentry" });
  const ana = await lab.provision("ana@reentry.test");
  expect((await lab.patch(ana.id, [{ op: "replace", path: "active", value: false }])).status).toBe(200);
  const refused = await lab.login(world.browser(), lab.connection.id, { sub: "ana-sub", email: "ana@reentry.test" });
  expect(refused.headers.get("location")).toContain("sso_membership_deactivated");
  expect(await memberOf(lab.vendorId, "ana@reentry.test")).toBeUndefined();
  expect((await lab.scim<ScimUserView>("GET", `/Users/${ana.id}`)).body.active).toBe(false);
  expect((await lab.patch(ana.id, [{ op: "replace", path: "active", value: true }])).status).toBe(200);
  const admitted = await lab.login(world.browser(), lab.connection.id, { sub: "ana-sub", email: "ana@reentry.test" });
  expect(admitted.headers.get("location")).not.toContain("error");
  expect((await memberOf(lab.vendorId, "ana@reentry.test"))?.role).toBe("viewer");
});

test("SCIM does not reactivate a user whose email left the domains of the connection", async () => {
  const lab = await createScimLab(harness, world, { slug: "dless" });
  const ana = await lab.provision("ana@dless.test");
  expect((await lab.patch(ana.id, [{ op: "replace", path: "active", value: false }])).status).toBe(200);
  const removed = await lab.client.request("PATCH", `/v1/sso/connections/${lab.connection.id}`, {
    body: { protocol: "oidc", domainIds: [] },
  });
  expect(removed.status).toBe(200);
  const on = await lab.patch(ana.id, [{ op: "replace", path: "active", value: true }]);
  expect([on.status, (on.body as { scimType?: string }).scimType]).toEqual([400, "invalidValue"]);
  const [user] = await harness.db.select().from(users).where(eq(users.email, "ana@dless.test"));
  const member = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, user?.id ?? "")));
  expect(member).toEqual([]);
});

test("the owner cannot be deactivated or removed by SCIM", async () => {
  const lab = await createScimLab(harness, world, { slug: "owner" });
  const dev = await lab.member("developer");
  await harness.db.update(users).set({ email: "boss@owner.test" }).where(eq(users.id, dev.user.userId));
  const boss = await lab.provision("boss@owner.test");
  await harness.db
    .update(memberships)
    .set({ role: "owner" })
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, dev.user.userId)));
  const deactivate = await lab.patch(boss.id, [{ op: "replace", path: "active", value: false }]);
  expect([deactivate.status, deactivate.body.scimType]).toEqual([409, "mutability"]);
  const remove = await lab.scim<ScimErrorView>("DELETE", `/Users/${boss.id}`);
  expect([remove.status, remove.body.scimType]).toEqual([409, "mutability"]);
  expect((await memberOf(lab.vendorId, "boss@owner.test"))?.role).toBe("owner");
});

test("DELETE removes the member and the SCIM record but never the user", async () => {
  const lab = await createScimLab(harness, world, { slug: "delete" });
  const ana = await lab.provision("ana@delete.test");
  const removed = await lab.scim("DELETE", `/Users/${ana.id}`);
  expect(removed.status).toBe(204);
  expect(await memberOf(lab.vendorId, "ana@delete.test")).toBeUndefined();
  expect(await userOf("ana@delete.test")).toBeDefined();
  expect(await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id))).toHaveLength(0);
  expect((await lab.scim("GET", `/Users/${ana.id}`)).status).toBe(404);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.user_deprovisioned")));
  expect(event?.data).toMatchObject({ action: "removed" });
});

test("PUT replaces the externalId, name and active of a user it owns, keeping what it does not send; the email changes only for its own accounts", async () => {
  const lab = await createScimLab(harness, world, { slug: "replace" });
  const ana = await lab.provision("ana@replace.test", { externalId: "old", displayName: "Ana" });
  const replaced = await lab.scim<ScimUserView>("PUT", `/Users/${ana.id}`, {
    body: { schemas: [USER_SCHEMA], userName: "ana@replace.test", displayName: "Ana Maria", externalId: "new" },
  });
  expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
  expect(replaced.body).toMatchObject({ displayName: "Ana Maria", externalId: "new", active: true });
  expect((await userOf("ana@replace.test"))?.name).toBe("Ana Maria");
  const renamed = await lab.scim<ScimUserView>("PUT", `/Users/${ana.id}`, {
    body: { schemas: [USER_SCHEMA], userName: "ana.lopez@replace.test" },
  });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  expect(renamed.body).toMatchObject({ userName: "ana.lopez@replace.test", externalId: "new" });
  const outside = await lab.scim<ScimErrorView>("PUT", `/Users/${ana.id}`, {
    body: { schemas: [USER_SCHEMA], userName: "ana@elsewhere.test" },
  });
  expect(outside.status).toBe(400);

  const other = await lab.provision("bia@replace.test");
  await harness.db.update(users).set({ provisionedByConnectionId: null }).where(eq(users.email, "bia@replace.test"));
  const foreign = await lab.scim<ScimErrorView>("PUT", `/Users/${other.id}`, {
    body: { schemas: [USER_SCHEMA], userName: "bia2@replace.test" },
  });
  expect([foreign.status, foreign.body.scimType]).toEqual([409, "mutability"]);
});

test("two simultaneous creations of the same person end in one member and one 409", async () => {
  const lab = await createScimLab(harness, world, { slug: "race" });
  const results = await Promise.all(
    [0, 1].map(() =>
      lab.scim<ScimUserView>("POST", "/Users", { body: { schemas: [USER_SCHEMA], userName: "ana@race.test" } }),
    ),
  );
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  const user = await userOf("ana@race.test");
  expect(
    await harness.db
      .select()
      .from(memberships)
      .where(eq(memberships.userId, user?.id ?? "")),
  ).toHaveLength(1);
  expect(
    await harness.db
      .select()
      .from(scimUsers)
      .where(eq(scimUsers.userId, user?.id ?? "")),
  ).toHaveLength(1);
});

test("a token of connection B reads the members but does not change one provisioned by connection A", async () => {
  const lab = await createScimLab(harness, world, { slug: "twin" });
  const second = await lab.createConnection(await lab.ownerBrowser(), { name: "second", domainIds: [] });
  expect(second.status, second.text).toBe(201);
  const ana = await lab.provision("ana@twin.test");
  const secondToken = await lab.client.request<{ token: string }>("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: second.body.id, expiresInDays: null },
  });
  expect(secondToken.status, secondToken.text).toBe(201);
  const asB = (method: string, path: string, body?: unknown) =>
    scimRequest<ScimUserView & ScimErrorView>(world, secondToken.body.token, method, path, { body });
  expect((await asB("GET", `/Users/${ana.id}`)).status).toBe(200);
  const patched = await asB("PATCH", `/Users/${ana.id}`, {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "replace", path: "active", value: false }],
  });
  expect([patched.status, patched.body.scimType]).toEqual([409, "mutability"]);
  expect((await asB("DELETE", `/Users/${ana.id}`)).status).toBe(409);
  expect((await memberOf(lab.vendorId, "ana@twin.test"))?.role).toBe("viewer");
});

test("without the license SCIM only deactivates and removes users: reading works, creating and anything that leaves a user active answer 403", async () => {
  const lab = await createScimLab(harness, world, { slug: "nolicense" });
  const ana = await lab.provision("ana@nolicense.test");
  const bruno = await lab.provision("bruno@nolicense.test");
  const carla = await lab.provision("carla@nolicense.test");
  const locked = await lockedWorld(harness, world);
  issuers.push(locked.issuer);
  const scim = <T>(method: string, path: string, body?: unknown) =>
    scimRequest<T>(locked.world, lab.token, method, path, { body });
  const patchBody = (value: boolean) => ({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "replace", path: "active", value }],
  });
  expect((await scim("GET", "/Users")).status).toBe(200);
  expect((await scim("GET", `/Users/${ana.id}`)).status).toBe(200);
  const created = await scim<ScimErrorView>("POST", "/Users", {
    schemas: [USER_SCHEMA],
    userName: "new@nolicense.test",
  });
  expect(created.status).toBe(403);
  expect(created.body.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);
  expect(await userOf("new@nolicense.test")).toBeUndefined();
  const stays = await scim("PATCH", `/Users/${ana.id}`, patchBody(true));
  expect(stays.status).toBe(403);
  const put = await scim("PUT", `/Users/${ana.id}`, { schemas: [USER_SCHEMA], userName: "ana@nolicense.test" });
  expect(put.status).toBe(403);
  const off = await scim<ScimUserView>("PATCH", `/Users/${ana.id}`, patchBody(false));
  expect([off.status, off.body.active]).toEqual([200, false]);
  const putOff = await scim<ScimUserView>("PUT", `/Users/${bruno.id}`, {
    schemas: [USER_SCHEMA],
    userName: "bruno@nolicense.test",
    active: false,
  });
  expect([putOff.status, putOff.body.active]).toEqual([200, false]);
  const back = await scim("PATCH", `/Users/${ana.id}`, patchBody(true));
  expect(back.status, "reactivating is a new access").toBe(403);
  expect((await scim("DELETE", `/Users/${carla.id}`)).status).toBe(204);
  expect(await memberOf(lab.vendorId, "carla@nolicense.test")).toBeUndefined();
  expect(await memberOf(lab.vendorId, "ana@nolicense.test")).toBeUndefined();
});
