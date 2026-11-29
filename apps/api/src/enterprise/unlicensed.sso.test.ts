import { afterEach, beforeEach, expect, test } from "bun:test";
import { scimGroupMappings, scimGroupMembers, scimTokens, scimUsers } from "@marquekey/db/enterprise/scim";
import { ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { and, count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { useHarness } from "../infra/testing.ts";
import { startMarquekeyIssuer } from "../license/license.test-lab.ts";
import {
  createScimLab,
  GROUP_SCHEMA,
  PATCH_SCHEMA,
  type ScimErrorView,
  type ScimGroupView,
  type ScimLab,
  type ScimUserView,
  scimRequest,
  USER_SCHEMA,
} from "./scim/test/scim.test-lab.ts";
import {
  createSsoLab,
  createSsoWorld,
  errorOf,
  type LabBrowser,
  type SsoWorld,
  worldOver,
} from "./sso/test/sso.test-lab.ts";
import { codeOf, endCustomer, expectNotLicensed, type Locked, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_sso");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
let licensed: SsoWorld;

afterEach(lab.reset);

beforeEach(async () => {
  licensed ??= createSsoWorld(harness);
  await licensed.resetRateLimits();
});

async function lockedWorld() {
  const issuer = lab.track(await startMarquekeyIssuer(harness.clock.now));
  const world = worldOver(harness, licensed.deps.outbound, licensed.routes, {
    marquekeyPublicKeys: [issuer.publicKey],
  });
  const locked: Locked = {
    issuer,
    app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, world.deps),
    deps: world.deps,
  };
  const carry = async (client: LabBrowser) => {
    const moved = world.browser();
    for (const [name, value] of client.cookies) {
      moved.cookies.set(name, value);
    }
    return moved;
  };
  return { world, locked, carry };
}

const vendorRead = (client: LabBrowser) =>
  client.request("GET", "/v1/products", { headers: { "marquekey-mode": "test" } });

const counts = async (vendorId: string) => {
  const one = async (
    table:
      | typeof ssoConnections
      | typeof ssoIdentities
      | typeof scimTokens
      | typeof scimUsers
      | typeof scimGroupMappings,
  ) => (await harness.db.select({ n: count() }).from(table).where(eq(table.vendorId, vendorId)))[0]?.n ?? 0;
  return {
    connections: await one(ssoConnections),
    identities: await one(ssoIdentities),
    tokens: await one(scimTokens),
    scimUsers: await one(scimUsers),
    mappings: await one(scimGroupMappings),
    members: (await harness.db.select({ n: count() }).from(memberships).where(eq(memberships.vendorId, vendorId)))[0]
      ?.n,
  };
};

const patchActive = (value: boolean) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: "replace", path: "active", value }],
});

async function scimWorld(slug: string) {
  const scimLab = await createScimLab(harness, licensed, { slug });
  const ana = await scimLab.provision(`ana@${slug}.test`);
  const bruno = await scimLab.provision(`bruno@${slug}.test`);
  const team = await scimLab.group("Team", [ana.id, bruno.id]);
  const mapped = await scimLab.client.request<{ id: string }>("POST", `/v1/scim/groups/${team.id}/mappings`, {
    body: { role: "developer" },
  });
  expect(mapped.status, mapped.text).toBe(201);
  return { scimLab, ana, bruno, team, mappedId: mapped.body.id };
}

const asScim = <T>(scimLab: ScimLab, world: SsoWorld, method: string, path: string, body?: unknown) =>
  scimRequest<T>(world, scimLab.token, method, path, { body });

test("the SSO login of an identity already linked keeps working without auth.sso", async () => {
  const ssoLab = await createSsoLab(harness, licensed, { slug: "unl-login" });
  const { connection } = await ssoLab.activeConnection();
  const oli = licensed.browser();
  await ssoLab.login(oli, connection.id, { sub: "oli", email: "oli@unl-login.test" });
  const { world, carry } = await lockedWorld();
  const before = await counts(ssoLab.vendorId);
  expect((await vendorRead(await carry(oli))).status, "the live SSO session").toBe(200);
  const again = world.browser();
  const started = await ssoLab.start(again, { connectionId: connection.id, purpose: "login" });
  const relogin = await ssoLab.callback(
    again,
    ssoLab.idp.authorize(started.location, { sub: "oli", email: "oli@unl-login.test" }),
  );
  expect(relogin.headers.get("location"), relogin.text).toBe("/dashboard");
  expect((await vendorRead(again)).status).toBe(200);
  expect(await counts(ssoLab.vendorId)).toEqual(before);
});

test("a user created by the connection never gets a password reset while the connection exists, licensed or not", async () => {
  const ssoLab = await createSsoLab(harness, licensed, { slug: "unl-jit" });
  const { connection } = await ssoLab.activeConnection();
  await ssoLab.login(licensed.browser(), connection.id, { sub: "zoe", email: "zoe@unl-jit.test" });
  const { world } = await lockedWorld();
  const outbox = async () => (await harness.sql<{ n: string }[]>`select count(*) as n from email_outbox`)[0]?.n;
  const before = await outbox();
  const asked = await world.browser().request("POST", "/v1/auth/request-password-reset", {
    body: { email: "zoe@unl-jit.test" },
  });
  expect(asked.status, asked.text).toBe(200);
  expect(await outbox()).toBe(before);
  const [zoe] = await harness.db.select().from(users).where(eq(users.email, "zoe@unl-jit.test"));
  expect(zoe?.provisionedByConnectionId).toBe(connection.id);
});

test("SCIM deactivations, removals and leaving groups keep working without auth.sso", async () => {
  const { scimLab, ana, bruno, team } = await scimWorld("unl-scim-down");
  const carla = await scimLab.provision("carla@unl-scim-down.test");
  const { world } = await lockedWorld();
  const before = await counts(scimLab.vendorId);
  const off = await asScim<ScimUserView>(scimLab, world, "PATCH", `/Users/${ana.id}`, patchActive(false));
  expect([off.status, off.body.active]).toEqual([200, false]);
  const removed = await asScim(scimLab, world, "DELETE", `/Users/${carla.id}`);
  expect(removed.status).toBe(204);
  const left = await asScim<ScimGroupView>(scimLab, world, "PATCH", `/Groups/${team.id}`, {
    schemas: [PATCH_SCHEMA],
    Operations: [{ op: "remove", path: `members[value eq "${bruno.id}"]` }],
  });
  expect(left.status, JSON.stringify(left.body)).toBe(200);
  const after = await counts(scimLab.vendorId);
  expect(after.scimUsers).toBeLessThanOrEqual(before.scimUsers);
  expect(after.connections).toBe(before.connections);
  expect(after.tokens).toBe(before.tokens);
  expect(after.mappings).toBe(before.mappings);
});

test("SCIM new users, new groups and reactivations answer 403 without auth.sso", async () => {
  const { scimLab, ana } = await scimWorld("unl-scim-up");
  const { world } = await lockedWorld();
  await asScim(scimLab, world, "PATCH", `/Users/${ana.id}`, patchActive(false));
  const before = await counts(scimLab.vendorId);
  const created = await asScim<ScimErrorView>(scimLab, world, "POST", "/Users", {
    schemas: [USER_SCHEMA],
    userName: "new@unl-scim-up.test",
  });
  expect(created.status).toBe(403);
  expect(created.body.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);
  const group = await asScim<ScimErrorView>(scimLab, world, "POST", "/Groups", {
    schemas: [GROUP_SCHEMA],
    displayName: "New",
  });
  expect(group.status).toBe(403);
  expect((await asScim(scimLab, world, "PATCH", `/Users/${ana.id}`, patchActive(true))).status).toBe(403);
  expect(await counts(scimLab.vendorId)).toEqual(before);
});

test("new connections, new mappings and linking new users answer 403 without auth.sso", async () => {
  const { scimLab, team } = await scimWorld("unl-new");
  const { world, carry } = await lockedWorld();
  const owner = await carry(await scimLab.ownerBrowser());
  const before = await counts(scimLab.vendorId);
  const connection = await scimLab.createConnection(owner, { name: "another", domainIds: [] });
  expectNotLicensed({ status: connection.status, json: connection.body });
  const mapping = await owner.request("POST", `/v1/scim/groups/${team.id}/mappings`, { body: { role: "admin" } });
  expect([mapping.status, codeOf({ json: mapping.body })]).toEqual([403, "feature_not_licensed"]);
  const newcomer = world.browser();
  const started = await scimLab.start(newcomer, { connectionId: scimLab.connection.id, purpose: "login" });
  const refused = await scimLab.callback(
    newcomer,
    scimLab.idp.authorize(started.location, { sub: "late", email: "late@unl-new.test" }),
  );
  expect(errorOf(refused)).toBe("feature_not_licensed");
  expect(await harness.db.select().from(users).where(eq(users.email, "late@unl-new.test"))).toHaveLength(0);
  expect(await counts(scimLab.vendorId)).toEqual(before);
});

test("connections, tokens and mappings are kept, and editing them answers 403", async () => {
  const { scimLab, mappedId } = await scimWorld("unl-keep");
  const { world, carry } = await lockedWorld();
  const owner = await carry(await scimLab.ownerBrowser());
  const before = await counts(scimLab.vendorId);
  const path = `/v1/sso/connections/${scimLab.connection.id}`;
  expect((await owner.request("GET", path)).status).toBe(200);
  const edit = await owner.request("PATCH", path, { body: { protocol: "oidc", name: "renamed" } });
  expect([edit.status, codeOf({ json: edit.body })]).toEqual([403, "feature_not_licensed"]);
  const token = await owner.request("POST", "/v1/scim/tokens", {
    body: { ssoConnectionId: scimLab.connection.id, expiresInDays: null },
  });
  expect(token.status).toBe(403);
  const reachable = await owner.request("DELETE", `/v1/scim/mappings/${mappedId}`);
  expect(reachable.status, "removing a mapping only lowers permissions").toBe(200);
  expect(world.browser()).toBeDefined();
  const after = await counts(scimLab.vendorId);
  expect(after.connections).toBe(before.connections);
  expect(after.tokens).toBe(before.tokens);
  expect(after.mappings).toBe(before.mappings - 1);
  const [still] = await harness.db
    .select()
    .from(ssoConnections)
    .where(and(eq(ssoConnections.id, scimLab.connection.id)));
  expect(still?.name).not.toBe("renamed");
  const members = await harness.db.select().from(scimGroupMembers);
  expect(members.length).toBeGreaterThan(0);
});

test("an end customer instance keeps refreshing while SSO is off", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const { locked } = await lockedWorld();
  await customer.refresh(locked.app.request);
});

test("the sso.users limit: up to the limit, one more is 409, two first logins at the last place leave one and a lower limit unlinks nobody", async () => {
  const ssoLab = await createSsoLab(harness, licensed, { slug: "unl-limit" });
  const { connection } = await ssoLab.activeConnection();
  const { world, locked } = await lockedWorld();
  await lab.install(locked, { features: ["auth.sso"], limits: { "sso.users": 3 } });
  const login = async (sub: string) => {
    const browser = world.browser();
    const started = await ssoLab.start(browser, { connectionId: connection.id, purpose: "login" });
    return ssoLab.callback(browser, ssoLab.idp.authorize(started.location, { sub, email: `${sub}@unl-limit.test` }));
  };
  expect((await login("one")).headers.get("location")).toBe("/dashboard");
  expect((await login("two")).headers.get("location")).toBe("/dashboard");
  const results = await Promise.all([login("three"), login("four")]);
  expect(results.map((result) => result.headers.get("location")).sort()).toEqual([
    "/dashboard",
    "/dashboard/sso/error?error=marquekey_limit_reached",
  ]);
  expect(errorOf(await login("five"))).toBe("marquekey_limit_reached");
  const linked = async () =>
    (await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connection.id))).length;
  expect(await linked()).toBe(3);
  harness.clock.advance(60_000);
  await lab.install(locked, { features: ["auth.sso"], limits: { "sso.users": 1 } });
  expect(await linked(), "lowering the limit unlinks nobody").toBe(3);
  expect((await login("one")).headers.get("location"), "a linked identity still signs in").toBe("/dashboard");
  expect(errorOf(await login("six"))).toBe("marquekey_limit_reached");
});

test("the sso.users limit counts SCIM: new users up to the limit, one more is 409, two at the last place leave one, and a reactivation past it is 409", async () => {
  const slug = "unl-scim-limit";
  const scimLab = await createScimLab(harness, licensed, { slug });
  const ana = await scimLab.provision(`ana@${slug}.test`);
  const { world, locked } = await lockedWorld();
  await lab.install(locked, { features: ["auth.sso"], limits: { "sso.users": 3 } });
  const create = (name: string) =>
    asScim<ScimErrorView>(scimLab, world, "POST", "/Users", {
      schemas: [USER_SCHEMA],
      userName: `${name}@${slug}.test`,
    });
  expect((await create("bruno")).status).toBe(201);
  const results = await Promise.all([create("carla"), create("dario")]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  const over = await create("eva");
  expect(over.status).toBe(409);
  expect(over.body.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);
  const provisioned = async () =>
    (await harness.db.select({ n: count() }).from(scimUsers).where(eq(scimUsers.vendorId, scimLab.vendorId)))[0]?.n;
  expect(await provisioned()).toBe(3);
  expect((await asScim(scimLab, world, "PATCH", `/Users/${ana.id}`, patchActive(false))).status).toBe(200);
  expect((await create("eva")).status).toBe(201);
  const reactivated = await asScim<ScimErrorView>(scimLab, world, "PATCH", `/Users/${ana.id}`, patchActive(true));
  expect(reactivated.status).toBe(409);
  const [anaRow] = await harness.db.select().from(scimUsers).where(eq(scimUsers.id, ana.id));
  const anaMember = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, scimLab.vendorId), eq(memberships.userId, anaRow?.userId ?? "")));
  expect(anaMember).toHaveLength(0);
});
