import { afterAll, beforeEach, expect, test } from "bun:test";
import { productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { scimGroupMappings, scimGroupMembers, scimGroups } from "@marquekey/db/enterprise/scim";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeProductRoleGrant } from "@marquekey/db/testing/roles.factory";
import { users } from "@marquekey/db/users";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../../infra/testing.ts";
import type { MarquekeyIssuer } from "../../license/license.test-lab.ts";
import { createSsoWorld, type SsoWorld } from "../sso/test/sso.test-lab.ts";
import {
  createScimLab,
  GROUP_SCHEMA,
  lockedWorld,
  PATCH_SCHEMA,
  type ScimErrorView,
  type ScimGroupView,
  type ScimLab,
  type ScimListView,
  scimRequest,
} from "./test/scim.test-lab.ts";

const harness = useHarness("scim_groups");
let world: SsoWorld;
const random = seededRandom("scim:groups");
const issuers: MarquekeyIssuer[] = [];

afterAll(async () => {
  await Promise.all(issuers.splice(0).map((issuer) => issuer.close()));
});

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

async function roleOf(lab: ScimLab, email: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.email, email));
  const [row] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, user?.id ?? "")));
  return row?.role;
}

let products = 0;

async function productOf(lab: ScimLab) {
  products += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `scim:groups:${lab.vendorId}:${products}`,
    tenant: { vendorId: lab.vendorId, productId: fixtureId(random, "prod_"), mode: "test", resellerId: null },
  });
  return makeProduct(ctx);
}

function mapping(lab: ScimLab, groupId: string, body: Record<string, unknown>) {
  return lab.client.request<{ id: string; role: string | null; productIds: string[] | null }>(
    "POST",
    `/v1/scim/groups/${groupId}/mappings`,
    { body },
  );
}

test("POST /Groups creates a group that the IdP finds by displayName or externalId and reads with its members", async () => {
  const lab = await createScimLab(harness, world, { slug: "gcreate" });
  const ana = await lab.provision("ana@gcreate.test");
  const created = await lab.scim<ScimGroupView>("POST", "/Groups", {
    body: { schemas: [GROUP_SCHEMA], displayName: "Engineering", externalId: "g-eng", members: [{ value: ana.id }] },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.headers.get("location")).toBe(created.body.meta.location);
  expect(created.body.members?.map((member) => member.value)).toEqual([ana.id]);
  const byName = await lab.scim<ScimListView<ScimGroupView>>(
    "GET",
    `/Groups?filter=${encodeURIComponent('displayName eq "engineering"')}`,
  );
  expect(byName.body.Resources.map((group) => group.id)).toEqual([created.body.id]);
  const byExternal = await lab.scim<ScimListView<ScimGroupView>>(
    "GET",
    `/Groups?filter=${encodeURIComponent('externalId eq "g-eng"')}`,
  );
  expect(byExternal.body.totalResults).toBe(1);
  const lean = await lab.scim<ScimGroupView>("GET", `/Groups/${created.body.id}?excludedAttributes=members`);
  expect(lean.body.members).toBeUndefined();
  const invalid = await lab.scim<ScimErrorView>("GET", `/Groups?filter=${encodeURIComponent('title eq "x"')}`);
  expect([invalid.status, invalid.body.scimType]).toEqual([400, "invalidFilter"]);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.group_synced")));
  expect(event?.data).toMatchObject({ action: "created", scimGroupId: created.body.id });
});

test("PATCH adds and removes members by SCIM id; an unknown or inactive member answers 400 and changes nothing", async () => {
  const lab = await createScimLab(harness, world, { slug: "gpatch" });
  const ana = await lab.provision("ana@gpatch.test");
  const bruno = await lab.provision("bruno@gpatch.test");
  const gone = await lab.provision("gone@gpatch.test", { active: false });
  const group = await lab.group("Team", [ana.id]);
  const added = await lab.patchGroup(group.id, [{ op: "add", path: "members", value: [{ value: bruno.id }] }]);
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  expect(added.body.members?.map((member) => member.value).sort()).toEqual([ana.id, bruno.id].sort());
  const removed = await lab.patchGroup(group.id, [{ op: "remove", path: `members[value eq "${ana.id}"]` }]);
  expect(removed.body.members?.map((member) => member.value)).toEqual([bruno.id]);
  const unknown = await lab.patchGroup(group.id, [{ op: "add", path: "members", value: [{ value: "scimu_nobody" }] }]);
  expect([unknown.status, unknown.body.scimType]).toEqual([400, "invalidValue"]);
  const inactive = await lab.patchGroup(group.id, [{ op: "add", path: "members", value: [{ value: gone.id }] }]);
  expect(inactive.status).toBe(400);
  const cleared = await lab.patchGroup(group.id, [{ op: "replace", path: "members", value: [] }]);
  expect(cleared.body.members).toEqual([]);
  const renamed = await lab.patchGroup(group.id, [{ op: "replace", path: "displayName", value: "Team B" }]);
  expect(renamed.body.displayName).toBe("Team B");
  expect(
    await harness.db.select().from(scimGroupMembers).where(eq(scimGroupMembers.scimGroupId, group.id)),
  ).toHaveLength(0);
});

test("a group of another connection answers 404, and a taken name (any capitals) or externalId answers 409", async () => {
  const lab = await createScimLab(harness, world, { slug: "gother" });
  const second = await lab.createConnection(await lab.ownerBrowser(), { name: "second", domainIds: [] });
  const secondToken = await lab.client.request<{ token: string }>("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: second.body.id, expiresInDays: null },
  });
  const group = await lab.group("Ops", [], { externalId: "ops" });
  const asB = scimRequest<ScimGroupView>(world, secondToken.body.token, "GET", `/Groups/${group.id}`);
  expect((await asB).status).toBe(404);
  expect((await scimRequest(world, secondToken.body.token, "DELETE", `/Groups/${group.id}`)).status).toBe(404);
  const sameName = await lab.scim<ScimErrorView>("POST", "/Groups", {
    body: { schemas: [GROUP_SCHEMA], displayName: "OPS" },
  });
  expect([sameName.status, sameName.body.scimType]).toEqual([409, "uniqueness"]);
  const sameExternal = await lab.scim<ScimErrorView>("POST", "/Groups", {
    body: { schemas: [GROUP_SCHEMA], displayName: "Other", externalId: "ops" },
  });
  expect(sameExternal.status).toBe(409);
  const other = await scimRequest<ScimGroupView>(world, secondToken.body.token, "POST", "/Groups", {
    body: { schemas: [GROUP_SCHEMA], displayName: "Ops" },
  });
  expect(other.status, "the same name is free in another connection").toBe(201);
});

test("a token of connection B cannot add a member provisioned by connection A to its groups", async () => {
  const lab = await createScimLab(harness, world, { slug: "gcross" });
  const ana = await lab.provision("ana@gcross.test");
  const second = await lab.createConnection(await lab.ownerBrowser(), { name: "second", domainIds: [] });
  const secondToken = await lab.client.request<{ token: string }>("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: second.body.id, expiresInDays: null },
  });
  const asB = <T>(method: string, path: string, body: unknown) =>
    scimRequest<T>(world, secondToken.body.token, method, path, { body });
  const groupB = await asB<ScimGroupView>("POST", "/Groups", { schemas: [GROUP_SCHEMA], displayName: "B admins" });
  expect(groupB.status, JSON.stringify(groupB.body)).toBe(201);
  expect((await mapping(lab, groupB.body.id, { role: "admin" })).status).toBe(201);
  const added = await asB<ScimErrorView>("PATCH", `/Groups/${groupB.body.id}`, {
    schemas: [PATCH_SCHEMA],
    Operations: [{ op: "add", path: "members", value: [{ value: ana.id }] }],
  });
  expect([added.status, added.body.scimType]).toEqual([400, "invalidValue"]);
  const created = await asB<ScimErrorView>("POST", "/Groups", {
    schemas: [GROUP_SCHEMA],
    displayName: "B others",
    members: [{ value: ana.id }],
  });
  expect(created.status).toBe(400);
  expect(await roleOf(lab, "ana@gcross.test")).toBe("viewer");
  expect(
    await harness.db.select().from(scimGroupMembers).where(eq(scimGroupMembers.scimGroupId, groupB.body.id)),
  ).toHaveLength(0);
});

test("a vendor role mapping gives members the widest role of their groups, never above admin, and leaves the owner alone", async () => {
  const lab = await createScimLab(harness, world, { slug: "gmap" });
  const ana = await lab.provision("ana@gmap.test");
  const dev = await lab.member("developer");
  await harness.db.update(users).set({ email: "boss@gmap.test" }).where(eq(users.id, dev.user.userId));
  const boss = await lab.provision("boss@gmap.test");
  await harness.db
    .update(memberships)
    .set({ role: "owner" })
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, dev.user.userId)));
  const builders = await lab.group("Builders", [ana.id, boss.id]);
  const admins = await lab.group("Admins");
  const refused = await mapping(lab, builders.id, { role: "owner" });
  expect(refused.status).toBe(400);
  const first = await mapping(lab, builders.id, { role: "developer" });
  expect(first.status, first.text).toBe(201);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("developer");
  expect(await roleOf(lab, "boss@gmap.test")).toBe("owner");
  const again = await mapping(lab, builders.id, { role: "support" });
  expect([again.status, (again.body as { code?: string }).code]).toEqual([409, "scim_mapping_exists"]);
  const second = await mapping(lab, admins.id, { role: "admin" });
  expect(second.status).toBe(201);
  await lab.patchGroup(admins.id, [{ op: "add", path: "members", value: [{ value: ana.id }] }]);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("admin");
  await lab.patchGroup(admins.id, [{ op: "remove", path: `members[value eq "${ana.id}"]` }]);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("developer");
  await lab.patchGroup(builders.id, [{ op: "remove", path: `members[value eq "${ana.id}"]` }]);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("viewer");

  await lab.patchGroup(builders.id, [{ op: "add", path: "members", value: [{ value: ana.id }] }]);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("developer");
  const removed = await lab.client.request("DELETE", `/v1/scim/mappings/${first.body.id}`);
  expect(removed.status, removed.text).toBe(200);
  expect(await roleOf(lab, "ana@gmap.test")).toBe("viewer");
  const listed = await lab.client.request<{ data: { id: string; memberCount: number; mappings: unknown[] }[] }>(
    "GET",
    "/v1/scim/groups",
  );
  expect(listed.status).toBe(200);
  expect(listed.body.data.find((group) => group.id === builders.id)).toMatchObject({ memberCount: 2, mappings: [] });
});

test("a product mapping creates the grants of the group, rejects what already has a grant, and removing it removes only its grants", async () => {
  const lab = await createScimLab(harness, world, { slug: "gproduct" });
  const ana = await lab.provision("ana@gproduct.test");
  const first = await productOf(lab);
  const second = await productOf(lab);
  const group = await lab.group("Sales", [ana.id]);
  const mapped = await mapping(lab, group.id, { role: "sales", productIds: [first.id, second.id] });
  expect(mapped.status, mapped.text).toBe(201);
  const grants = await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, group.id));
  expect(grants.map((grant) => [grant.subjectKind, grant.productId, grant.role, grant.createdBy]).sort()).toEqual(
    [first.id, second.id].sort().map((productId) => ["scim_group", productId, "sales", mapped.body.id]),
  );
  expect(await roleOf(lab, "ana@gproduct.test"), "a product mapping leaves the vendor role").toBe("viewer");

  const duplicate = await mapping(lab, group.id, { role: "support", productIds: [first.id] });
  expect([duplicate.status, (duplicate.body as { code?: string }).code]).toEqual([409, "grant_exists"]);
  expect(
    await harness.db.select().from(scimGroupMappings).where(eq(scimGroupMappings.scimGroupId, group.id)),
  ).toHaveLength(1);
  const unknown = await mapping(lab, group.id, { role: "support", productIds: ["prod_01J0000000000000000000NONE"] });
  expect(unknown.status).toBe(404);
  const rival = await createScimLab(harness, world, { slug: "gproduct-rival" });
  const foreign = await productOf(rival);
  const stolen = await mapping(lab, group.id, { role: "support", productIds: [foreign.id] });
  expect(stolen.status).toBe(404);
  const inGroup = await mapping(rival, group.id, { role: "support" });
  expect(inGroup.status, "a group of another vendor is not found").toBe(404);

  const ctx = createFixtureContext(harness.sql, {
    seed: "scim:groups:manual",
    tenant: { vendorId: lab.vendorId, productId: first.id, mode: "test", resellerId: null },
  });
  const other = await createScimLab(harness, world, { slug: "gproduct2" });
  await makeProductRoleGrant(ctx, {
    productId: first.id,
    subjectKind: "user",
    subjectId: lab.owner.userId,
    role: "viewer",
    createdBy: lab.owner.userId,
  });
  const removed = await lab.client.request("DELETE", `/v1/scim/mappings/${mapped.body.id}`);
  expect(removed.status).toBe(200);
  expect(
    await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, group.id)),
  ).toHaveLength(0);
  expect(
    await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, lab.owner.userId)),
  ).toHaveLength(1);
  expect(other.vendorId).not.toBe(lab.vendorId);
});

test("a custom role needs products, and an archived or foreign role is rejected", async () => {
  const lab = await createScimLab(harness, world, { slug: "gcustom" });
  const product = await productOf(lab);
  const group = await lab.group("Support");
  const roleId = fixtureId(random, "crl_");
  await harness.db.insert(roleDefinitions).values({
    id: roleId,
    vendorId: lab.vendorId,
    name: "Reader",
    permissions: ["customers:manage=read"],
  });
  const withoutProducts = await mapping(lab, group.id, { customRoleId: roleId });
  expect(withoutProducts.status).toBe(400);
  const both = await mapping(lab, group.id, { role: "viewer", customRoleId: roleId, productIds: [product.id] });
  expect(both.status).toBe(400);
  const ok = await mapping(lab, group.id, { customRoleId: roleId, productIds: [product.id] });
  expect(ok.status, ok.text).toBe(201);
  const [grant] = await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, group.id));
  expect(grant).toMatchObject({ customRoleId: roleId, role: null });
  await harness.db
    .update(roleDefinitions)
    .set({ archivedAt: harness.clock.now() })
    .where(eq(roleDefinitions.id, roleId));
  const second = await productOf(lab);
  const archived = await mapping(lab, group.id, { customRoleId: roleId, productIds: [second.id] });
  expect(archived.status).toBe(404);
  const missing = await mapping(lab, "scimg_01J0000000000000000000NONE", { role: "viewer" });
  expect(missing.status).toBe(404);
});

test("deleting the group deletes its members, mappings and grants and drops the roles it gave", async () => {
  const lab = await createScimLab(harness, world, { slug: "gdelete" });
  const ana = await lab.provision("ana@gdelete.test");
  const product = await productOf(lab);
  const group = await lab.group("Temp", [ana.id]);
  expect((await mapping(lab, group.id, { role: "admin" })).status).toBe(201);
  expect((await mapping(lab, group.id, { role: "sales", productIds: [product.id] })).status).toBe(201);
  expect(await roleOf(lab, "ana@gdelete.test")).toBe("admin");
  const deleted = await lab.scim("DELETE", `/Groups/${group.id}`);
  expect(deleted.status).toBe(204);
  expect(await harness.db.select().from(scimGroups).where(eq(scimGroups.id, group.id))).toHaveLength(0);
  expect(
    await harness.db.select().from(scimGroupMembers).where(eq(scimGroupMembers.scimGroupId, group.id)),
  ).toHaveLength(0);
  expect(
    await harness.db.select().from(scimGroupMappings).where(eq(scimGroupMappings.scimGroupId, group.id)),
  ).toHaveLength(0);
  expect(
    await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.subjectId, group.id)),
  ).toHaveLength(0);
  expect(await roleOf(lab, "ana@gdelete.test")).toBe("viewer");
});

test("deactivating a user takes them out of their groups", async () => {
  const lab = await createScimLab(harness, world, { slug: "gcascade" });
  const ana = await lab.provision("ana@gcascade.test");
  const group = await lab.group("Crew", [ana.id]);
  expect((await mapping(lab, group.id, { role: "support" })).status).toBe(201);
  const off = await lab.patch(ana.id, [{ op: "replace", path: "active", value: false }]);
  expect(off.status).toBe(200);
  const read = await lab.scim<ScimGroupView>("GET", `/Groups/${group.id}`);
  expect(read.body.members).toEqual([]);
});

test("without the license a group cannot be created, renamed or grown and no mapping can be added, while removing and deleting still work", async () => {
  const lab = await createScimLab(harness, world, { slug: "gnolicense" });
  const ana = await lab.provision("ana@gnolicense.test");
  const bruno = await lab.provision("bruno@gnolicense.test");
  const team = await lab.group("Team", [ana.id, bruno.id]);
  const spare = await lab.group("Spare");
  const mapped = await mapping(lab, team.id, { role: "developer" });
  expect(await roleOf(lab, "ana@gnolicense.test")).toBe("developer");
  const locked = await lockedWorld(harness, world);
  issuers.push(locked.issuer);
  const scim = <T>(method: string, path: string, body?: unknown) =>
    scimRequest<T>(locked.world, lab.token, method, path, { body });
  const patch = (operations: Record<string, unknown>[]) => ({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: operations,
  });
  expect((await scim("GET", `/Groups/${team.id}`)).status).toBe(200);
  const created = await scim<ScimErrorView>("POST", "/Groups", { schemas: [GROUP_SCHEMA], displayName: "New" });
  expect(created.status).toBe(403);
  const renamed = await scim(
    "PATCH",
    `/Groups/${team.id}`,
    patch([{ op: "replace", path: "displayName", value: "X" }]),
  );
  expect(renamed.status).toBe(403);
  const grown = await scim(
    "PATCH",
    `/Groups/${spare.id}`,
    patch([{ op: "add", path: "members", value: [{ value: ana.id }] }]),
  );
  expect(grown.status).toBe(403);
  const shrunk = await scim<ScimGroupView>(
    "PATCH",
    `/Groups/${team.id}`,
    patch([{ op: "remove", path: `members[value eq "${ana.id}"]` }]),
  );
  expect(shrunk.status, JSON.stringify(shrunk.body)).toBe(200);
  expect(await roleOf(lab, "ana@gnolicense.test"), "leaving a group only lowers").toBe("viewer");
  expect(await roleOf(lab, "bruno@gnolicense.test")).toBe("developer");

  const owner = await locked.world.signedIn(lab.ownerPrincipal, lab.owner);
  const closed = await owner.request<{ code: string }>("POST", `/v1/scim/groups/${spare.id}/mappings`, {
    body: { role: "admin" },
  });
  expect([closed.status, closed.body.code]).toEqual([403, "feature_not_licensed"]);
  const reachable = await owner.request("DELETE", `/v1/scim/mappings/${mapped.body.id}`);
  expect(reachable.status, "removing a mapping only lowers permissions").toBe(200);
  expect(await roleOf(lab, "bruno@gnolicense.test")).toBe("viewer");
  expect((await scim("DELETE", `/Groups/${team.id}`)).status).toBe(204);
});
