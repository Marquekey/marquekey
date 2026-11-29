import { beforeEach, expect, test } from "bun:test";
import { scimGroupMembers, scimGroups, scimTokens, scimUsers } from "@marquekey/db/enterprise/scim";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { rateLimits } from "@marquekey/db/rate-limits";
import { users } from "@marquekey/db/users";
import { hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../../infra/testing.ts";
import { createSsoWorld, type SsoWorld } from "../sso/test/sso.test-lab.ts";
import { createScimLab, type ScimErrorView, type ScimListView, scimRequest } from "./test/scim.test-lab.ts";

const harness = useHarness("scim");
let world: SsoWorld;
beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

async function memberRole(vendorId: string, email: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.email, email));
  const [row] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, user?.id ?? "")));
  return row;
}

interface TokenList {
  baseUrl: string;
  items: { id: string; status: string; prefix: string; lastUsedAt: string | null }[];
}

test("only the owner creates a token, it is shown once, only its hash is stored and the event names the owner", async () => {
  const lab = await createScimLab(harness, world, { slug: "tokens" });
  const admin = await lab.member("admin");
  const forbidden = await admin.browser.request("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: lab.connection.id, expiresInDays: null },
  });
  expect(forbidden.status).toBe(403);

  const created = await lab.client.request<{
    token: string;
    baseUrl: string;
    scimToken: { id: string; prefix: string };
  }>("POST", "/v1/scim/tokens", { body: { ssoConnectionId: lab.connection.id, expiresInDays: 30 } });
  expect(created.status, created.text).toBe(201);
  expect(created.body.token).toMatch(/^mk_scim_[A-Za-z0-9_-]{43}$/);
  expect(created.body.baseUrl).toBe("http://localhost/scim/v2");
  expect(created.body.scimToken.prefix).toBe(created.body.token.slice(0, 12));
  const [row] = await harness.db.select().from(scimTokens).where(eq(scimTokens.id, created.body.scimToken.id));
  expect(row?.tokenHash).toBe(hashSecret(created.body.token));
  expect(row?.expiresAt?.toISOString()).toBe(addDays(harness.clock.now(), 30).toISOString());
  expect(JSON.stringify(row)).not.toContain(created.body.token);

  const listed = await lab.client.request<TokenList>("GET", "/v1/scim/tokens");
  expect(listed.status).toBe(200);
  expect(listed.text).not.toContain(created.body.token);
  expect(listed.body.items).toHaveLength(2);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.token_created")));
  expect(event?.actorId).toBe(lab.owner.userId);

  const other = await createScimLab(harness, world, { slug: "tokens-other" });
  const foreign = await lab.client.request("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: other.connection.id, expiresInDays: null },
  });
  expect(foreign.status).toBe(404);
  const tooLong = await lab.client.request<{ code: string }>("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: lab.connection.id, expiresInDays: 3000 },
  });
  expect(tooLong.status).toBe(400);
});

test("a request without a token, with an unknown, revoked or expired token answers 401 in the SCIM error format", async () => {
  const lab = await createScimLab(harness, world, { slug: "auth" });
  const missing = await scimRequest<ScimErrorView>(world, null, "GET", "/Users");
  expect(missing.status).toBe(401);
  expect(missing.headers.get("content-type")).toBe("application/scim+json");
  expect(missing.body.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);
  expect(missing.body.status).toBe("401");
  expect((await scimRequest(world, "mk_scim_unknown", "GET", "/Users")).status).toBe(401);
  expect((await scimRequest(world, "not-a-scim-token", "GET", "/Users")).status).toBe(401);
  expect((await lab.scim("GET", "/Users")).status).toBe(200);

  const expiring = await lab.createToken(lab.connection.id, 1);
  expect((await scimRequest(world, expiring.token, "GET", "/Users")).status).toBe(200);
  harness.clock.set(addDays(harness.clock.now(), 1));
  expect((await scimRequest(world, expiring.token, "GET", "/Users")).status).toBe(401);
  harness.clock.set(addDays(harness.clock.now(), -1));

  const revoked = await lab.client.request("DELETE", `/v1/scim/tokens/${lab.tokenId}`);
  expect(revoked.status, revoked.text).toBe(200);
  expect((await lab.scim("GET", "/Users")).status).toBe(401);
  const listed = await lab.client.request<TokenList>("GET", "/v1/scim/tokens");
  expect(listed.body.items.find((item) => item.id === lab.tokenId)?.status).toBe("revoked");
  expect(listed.body.items.find((item) => item.id === expiring.id)?.status).toBe("active");
  const revocations = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "scim.token_revoked")));
  expect(revocations).toHaveLength(1);
});

test("a token stops working for good when its creator stops being the owner", async () => {
  const lab = await createScimLab(harness, world, { slug: "creator" });
  expect((await lab.scim("GET", "/Users")).status).toBe(200);
  await harness.db
    .update(memberships)
    .set({ role: "admin" })
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, lab.owner.userId)));
  expect((await lab.scim("GET", "/Users")).status).toBe(401);
  await harness.db
    .update(memberships)
    .set({ role: "owner" })
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, lab.owner.userId)));
  expect((await lab.scim("GET", "/Users")).status, "giving the ownership back does not revive it").toBe(401);
  const [row] = await harness.db.select().from(scimTokens).where(eq(scimTokens.id, lab.tokenId));
  expect(row?.revokedAt).not.toBeNull();
  const fresh = await lab.createToken();
  expect((await scimRequest(world, fresh.token, "GET", "/Users")).status).toBe(200);
  await harness.db.update(users).set({ deactivatedAt: harness.clock.now() }).where(eq(users.id, lab.owner.userId));
  expect((await scimRequest(world, fresh.token, "GET", "/Users")).status).toBe(401);
});

test("the discovery endpoints describe the service: patch and filter, no bulk, sort or etag, users and groups", async () => {
  const lab = await createScimLab(harness, world, { slug: "discovery" });
  const config = await lab.scim<Record<string, { supported: boolean }>>("GET", "/ServiceProviderConfig");
  expect(config.status).toBe(200);
  expect(config.headers.get("content-type")).toBe("application/scim+json");
  expect(config.body.patch?.supported).toBe(true);
  expect(config.body.filter?.supported).toBe(true);
  expect(config.body.bulk?.supported).toBe(false);
  expect(config.body.sort?.supported).toBe(false);
  expect(config.body.etag?.supported).toBe(false);
  const types = await lab.scim<ScimListView<{ id: string; endpoint: string }>>("GET", "/ResourceTypes");
  expect(types.body.Resources.map((type) => type.endpoint)).toEqual(["/Users", "/Groups"]);
  const schemas = await lab.scim<ScimListView<{ id: string; attributes: { name: string }[] }>>("GET", "/Schemas");
  expect(schemas.body.Resources[0]?.id).toBe("urn:ietf:params:scim:schemas:core:2.0:User");
  expect(schemas.body.Resources[0]?.attributes.some((attribute) => attribute.name === "userName")).toBe(true);
});

test("the token is rate limited per minute and records its last use at most once per minute", async () => {
  const lab = await createScimLab(harness, world, { slug: "limits" });
  expect((await lab.scim("GET", "/Users")).status).toBe(200);
  const [used] = await harness.db.select().from(scimTokens).where(eq(scimTokens.id, lab.tokenId));
  expect(used?.lastUsedAt?.toISOString()).toBe(harness.clock.now().toISOString());
  harness.clock.advance(30_000);
  await lab.scim("GET", "/Users");
  const [same] = await harness.db.select().from(scimTokens).where(eq(scimTokens.id, lab.tokenId));
  expect(same?.lastUsedAt?.toISOString()).toBe(used?.lastUsedAt?.toISOString());

  await harness.db
    .update(rateLimits)
    .set({ count: 600 })
    .where(eq(rateLimits.key, `scim:token:${lab.tokenId}`));
  const limited = await lab.scim<ScimErrorView>("GET", "/Users");
  expect(limited.status).toBe(429);
  expect(limited.body.status).toBe("429");
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
});

test("the token of another vendor reads and changes nothing of this one", async () => {
  const lab = await createScimLab(harness, world, { slug: "mine" });
  const rival = await createScimLab(harness, world, { slug: "rival" });
  const ana = await lab.provision("ana@mine.test");
  const staff = await lab.group("Staff", [ana.id]);
  const mine = await lab.scim<ScimListView<unknown>>("GET", "/Users");
  expect(mine.body.totalResults).toBe(1);
  const theirs = await rival.scim<ScimListView<unknown>>("GET", "/Users");
  expect(theirs.body.totalResults).toBe(0);
  expect((await rival.scim("GET", `/Users/${ana.id}`)).status).toBe(404);
  expect((await rival.scim("DELETE", `/Users/${ana.id}`)).status).toBe(404);
  expect((await rival.patch(ana.id, [{ op: "replace", path: "active", value: false }])).status).toBe(404);
  const before = await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id));
  const beforeGroup = await harness.db.select().from(scimGroups).where(eq(scimGroups.id, staff.id));
  const replacedUser = await rival.scim<ScimErrorView>("PUT", `/Users/${ana.id}`, {
    body: { userName: "ana@mine.test", displayName: "Hijacked", externalId: "stolen", active: false },
  });
  expect(replacedUser.status).toBe(404);
  const replacedGroup = await rival.scim<ScimErrorView>("PUT", `/Groups/${staff.id}`, {
    body: { displayName: "Hijacked", externalId: "stolen", members: [] },
  });
  expect(replacedGroup.status).toBe(404);
  expect(await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id))).toEqual(before);
  expect(await harness.db.select().from(scimGroups).where(eq(scimGroups.id, staff.id))).toEqual(beforeGroup);
  expect(
    await harness.db.select().from(scimGroupMembers).where(eq(scimGroupMembers.scimGroupId, staff.id)),
  ).toHaveLength(1);
  expect((await memberRole(lab.vendorId, ana.userName))?.role).toBe("viewer");
  expect((await rival.scim("GET", `/Groups/${staff.id}`)).status).toBe(404);
  expect((await rival.scim("DELETE", `/Groups/${staff.id}`)).status).toBe(404);
  expect((await rival.patchGroup(staff.id, [{ op: "remove", path: "members" }])).status).toBe(404);
  const groups = await rival.scim<ScimListView<unknown>>("GET", "/Groups");
  expect(groups.body.totalResults).toBe(0);
  const outsider = await rival.scim<ScimErrorView>("POST", "/Groups", {
    body: { displayName: "Intruders", members: [{ value: ana.id }] },
  });
  expect(outsider.status).toBe(400);
  const [still] = await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id));
  expect(still?.vendorId).toBe(lab.vendorId);
});

test("deleting the SSO connection deletes its tokens and SCIM users and leaves the members in place", async () => {
  const lab = await createScimLab(harness, world, { slug: "cascade" });
  const ana = await lab.provision("ana@cascade.test");
  const deleted = await lab.client.request("DELETE", `/v1/sso/connections/${lab.connection.id}`);
  expect(deleted.status, deleted.text).toBe(200);
  expect(await harness.db.select().from(scimTokens).where(eq(scimTokens.id, lab.tokenId))).toHaveLength(0);
  expect(await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id))).toHaveLength(0);
  const [person] = await harness.db.select().from(users).where(eq(users.email, "ana@cascade.test"));
  expect(person?.provisionedByConnectionId).toBeNull();
  const [member] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, lab.vendorId), eq(memberships.userId, person?.id ?? "")));
  expect(member?.role).toBe("viewer");
  expect(await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, lab.connection.id))).toHaveLength(
    0,
  );
});
