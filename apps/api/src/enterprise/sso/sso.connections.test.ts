import { beforeEach, expect, test } from "bun:test";
import { domains } from "@marquekey/db/domains";
import { ssoAuthRequests, ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { sessions } from "@marquekey/db/sessions";
import { users } from "@marquekey/db/users";
import { and, eq } from "drizzle-orm";
import { FIXED_NOW, useHarness } from "../../infra/testing.ts";
import { purgeSsoRequests } from "./sso.login.ts";
import { jwksCacheSize } from "./sso.oidc.ts";
import { createTestIdp } from "./sso.test-idp.ts";
import { type ConnectionView, createSsoLab, createSsoWorld, errorOf, type LabBrowser } from "./test/sso.test-lab.ts";

const harness = useHarness("sso_connections");
let world: ReturnType<typeof createSsoWorld>;

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

interface TestResult {
  passed: boolean;
  error: string | null;
  subject: string;
  email: string;
  emailInDomains: boolean;
  claims: Record<string, unknown>;
}

async function identitiesOf(connectionId: string) {
  return harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connectionId));
}

async function me(client: LabBrowser) {
  return client.request<{ user: { email: string }; session: { authMethod: string } }>("GET", "/v1/me");
}

function codeOf(response: { body: unknown }) {
  return (response.body as { code?: string } | null)?.code;
}

test("only the owner configures SSO, after a fresh reauthentication, and the client secret is sealed and never returned", async () => {
  const lab = await createSsoLab(harness, world, { slug: "conf" });
  const admin = await lab.member("admin");
  expect((await admin.browser.request("GET", "/v1/sso/connections")).status).toBe(403);
  expect((await lab.createConnection(admin.browser)).status).toBe(403);

  const stale = await world.signedIn(
    { ...lab.ownerPrincipal, authenticatedAt: new Date(FIXED_NOW.getTime() - 60 * 60_000) },
    lab.owner,
  );
  const refused = await lab.createConnection(stale);
  expect([refused.status, codeOf(refused)]).toEqual([403, "reauth_required"]);

  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  expect(created.status, created.text).toBe(201);
  expect(created.body.status).toBe("draft");
  expect(created.body.domains.map((domain) => domain.hostname)).toEqual(["conf.test"]);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "sso.connection_created")));
  expect(event?.data).toMatchObject({ connectionId: created.body.id, protocol: "oidc" });
  const [row] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id));
  expect(row?.secretsEnc).toBeTruthy();
  expect(row?.secretsEnc?.includes(lab.idp.clientSecret)).toBe(false);
  expect(created.text.includes(lab.idp.clientSecret)).toBe(false);
});

test("the issuer and every endpoint of its discovery must use https, and an unreachable issuer is not saved", async () => {
  const lab = await createSsoLab(harness, world, { slug: "https" });
  const owner = await lab.ownerBrowser();
  expect((await lab.createConnection(owner, { issuer: "http://idp.https.test" })).status).toBe(400);
  const insecure = await createTestIdp({ issuer: "https://insecure.https.test", now: harness.clock.now });
  world.routes.set("insecure.https.test", async (request) => {
    const response = await insecure.handle(request);
    const body = (await response.json()) as Record<string, unknown>;
    return Response.json({ ...body, token_endpoint: "http://insecure.https.test/token" });
  });
  const listed = await lab.createConnection(owner, { issuer: insecure.issuer });
  expect([listed.status, codeOf(listed)]).toEqual([502, "idp_invalid_response"]);
  const missing = await lab.createConnection(owner, { issuer: "https://nowhere.https.test" });
  expect([missing.status, codeOf(missing)]).toEqual([502, "idp_unreachable"]);
  const impostor = await createTestIdp({ issuer: "https://other.https.test", now: harness.clock.now });
  world.routes.set("mismatch.https.test", impostor.handle);
  const mismatch = await lab.createConnection(owner, { issuer: "https://mismatch.https.test" });
  expect([mismatch.status, codeOf(mismatch)]).toEqual([502, "idp_invalid_response"]);
  const symmetric = await createTestIdp({ issuer: "https://hmac.https.test", now: harness.clock.now });
  world.routes.set("hmac.https.test", async (request) => {
    const response = await symmetric.handle(request);
    const body = (await response.json()) as Record<string, unknown>;
    return Response.json({ ...body, id_token_signing_alg_values_supported: ["HS256"] });
  });
  const onlyHmac = await lab.createConnection(owner, { issuer: symmetric.issuer });
  expect([onlyHmac.status, codeOf(onlyHmac)]).toEqual([502, "idp_invalid_response"]);
});

test("Google needs the hosted domain and Entra ID a fixed tenant that is not shared", async () => {
  const lab = await createSsoLab(harness, world, { slug: "multi" });
  const owner = await lab.ownerBrowser();
  const google = await createTestIdp({ issuer: "https://accounts.google.com", now: harness.clock.now });
  world.routes.set("accounts.google.com", google.handle);
  expect((await lab.createConnection(owner, { issuer: google.issuer, domainIds: [] })).status).toBe(400);
  const withHd = await lab.createConnection(owner, {
    issuer: google.issuer,
    clientId: google.clientId,
    tenantRestriction: { hd: "multi.test" },
    domainIds: [],
  });
  expect(withHd.status, withHd.text).toBe(201);
  for (const tenant of ["common", "organizations", "consumers", "9188040d-6c67-4c5b-b112-36a304b66dad"]) {
    const shared = await lab.createConnection(owner, {
      issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
      domainIds: [],
    });
    expect(shared.status, tenant).toBe(400);
  }
  const tid = "11111111-2222-3333-4444-555555555555";
  const entra = await createTestIdp({
    issuer: `https://login.microsoftonline.com/${tid}/v2.0`,
    now: harness.clock.now,
  });
  world.routes.set("login.microsoftonline.com", entra.handle);
  const preferred = await lab.createConnection(owner, {
    issuer: entra.issuer,
    clientId: entra.clientId,
    emailClaim: "preferred_username",
    domainIds: [],
  });
  expect(preferred.status).toBe(400);
  const fixed = await lab.createConnection(owner, {
    issuer: entra.issuer,
    clientId: entra.clientId,
    emailClaim: "upn",
    domainIds: [],
  });
  expect(fixed.status, fixed.text).toBe(201);
  expect((fixed.body as unknown as { tenantRestriction: unknown }).tenantRestriction).toEqual({ tid });
});

test("a draft connection only runs tests: the claims are shown once and no user, identity or session is created", async () => {
  const lab = await createSsoLab(harness, world, { slug: "draft" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  const refused = await lab.start(world.browser(), { connectionId: created.body.id, purpose: "login" });
  expect([refused.response.status, codeOf(refused.response)]).toEqual([403, "sso_unavailable"]);
  const tested = await lab.login(owner, created.body.id, { sub: "tess", email: "tess@draft.test" }, "test");
  expect(tested.status).toBe(302);
  const location = tested.headers.get("location") ?? "";
  expect(location).toMatch(/^\/dashboard\/organization\/sso\?test=ssi_/);
  const requestId = new URL(location, "http://localhost").searchParams.get("test") ?? "";
  const read = await owner.request<TestResult>("POST", `/v1/sso/test-results/${requestId}`);
  expect(read.status, read.text).toBe(200);
  expect(read.body).toMatchObject({ passed: true, email: "tess@draft.test", subject: "tess", emailInDomains: true });
  expect(read.body.claims.iss).toBe(lab.idp.issuer);
  const again = await owner.request("POST", `/v1/sso/test-results/${requestId}`);
  expect(again.status).toBe(404);
  expect(await harness.db.select().from(users).where(eq(users.email, "tess@draft.test"))).toHaveLength(0);
  expect(await identitiesOf(created.body.id)).toHaveLength(0);
  const [connection] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id));
  expect(connection?.lastTestPassedAt).toBeTruthy();
});

test("the JWKS cache keeps one entry per tested connection and drops it when the connection is deleted", async () => {
  const lab = await createSsoLab(harness, world, { slug: "jwks" });
  const owner = await lab.ownerBrowser();
  const before = jwksCacheSize();
  const first = await lab.createConnection(owner, { domainIds: [] });
  await lab.login(owner, first.body.id, { sub: "a", email: "a@jwks.test" }, "test");
  await lab.login(owner, first.body.id, { sub: "a", email: "a@jwks.test" }, "test");
  expect(jwksCacheSize()).toBe(before + 1);
  const deleted = await owner.request("DELETE", `/v1/sso/connections/${first.body.id}`);
  expect(deleted.status, deleted.text).toBe(200);
  expect(jwksCacheSize()).toBe(before);
});

test("an edit of a connection that changed after it was read answers 409 and keeps the other change", async () => {
  const lab = await createSsoLab(harness, world, { slug: "edits" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner, { domainIds: [] });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const other = harness.db.transaction(async (tx) => {
    const [row] = await tx.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id)).for("update");
    markLocked();
    await released;
    await tx
      .update(ssoConnections)
      .set({ config: { ...(row?.config as Record<string, unknown>), emailClaim: "mail" } })
      .where(eq(ssoConnections.id, created.body.id));
  });
  await locked;
  const editing = owner.request("PATCH", `/v1/sso/connections/${created.body.id}`, {
    body: { protocol: "oidc", name: "Renamed" },
  });
  const isWaitingForTheLock = async () =>
    (
      await harness.sql`select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and query ilike '%sso_connections%'`
    ).length > 0;
  while (!(await isWaitingForTheLock())) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  release();
  await other;
  const answer = await editing;
  expect([answer.status, codeOf(answer)]).toEqual([409, "sso_connection_changed"]);
  const [row] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id));
  expect((row?.config as { emailClaim?: string } | undefined)?.emailClaim).toBe("mail");
  expect(row?.name).not.toBe("Renamed");
});

test("testing a connection needs a session of an owner of its vendor", async () => {
  const lab = await createSsoLab(harness, world, { slug: "tester" });
  const created = await lab.createConnection(await lab.ownerBrowser());
  const admin = await lab.member("admin");
  expect((await lab.start(admin.browser, { connectionId: created.body.id, purpose: "test" })).response.status).toBe(
    403,
  );
  expect((await lab.start(world.browser(), { connectionId: created.body.id, purpose: "test" })).response.status).toBe(
    401,
  );
});

test("activating needs a test after the last identity change and a verified domain", async () => {
  const lab = await createSsoLab(harness, world, { slug: "activate" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner, { domainIds: [] });
  const activate = () => owner.request<ConnectionView>("POST", `/v1/sso/connections/${created.body.id}/activate`);
  expect(codeOf(await activate())).toBe("sso_connection_not_ready");
  await lab.login(owner, created.body.id, { sub: "t", email: "t@activate.test" }, "test");
  expect(codeOf(await activate())).toBe("sso_connection_not_ready");
  const patched = await owner.request("PATCH", `/v1/sso/connections/${created.body.id}`, {
    body: { protocol: "oidc", domainIds: [lab.domainId] },
  });
  expect(patched.status, patched.text).toBe(200);
  const activated = await activate();
  expect([activated.status, activated.body.status]).toEqual([200, "active"]);
  const [row] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id));
  expect(row?.firstActivatedAt).toBeTruthy();
});

test("a domain belongs to one connection and must be a verified domain of the vendor", async () => {
  const lab = await createSsoLab(harness, world, { slug: "unique" });
  const owner = await lab.ownerBrowser();
  expect((await lab.createConnection(owner)).status).toBe(201);
  const taken = await lab.createConnection(owner, { name: "second" });
  expect([taken.status, codeOf(taken)]).toEqual([409, "sso_domain_taken"]);
  const other = await createSsoLab(harness, world, { slug: "other" });
  const foreign = await lab.createConnection(owner, { name: "foreign", domainIds: [other.domainId] });
  expect(foreign.status).toBe(404);
  await harness.db.update(domains).set({ verifiedAt: null }).where(eq(domains.id, other.domainId));
  const pending = await other.createConnection(await other.ownerBrowser());
  expect([pending.status, codeOf(pending)]).toEqual([422, "sso_domain_not_verified"]);
});

test("a new issuer, client or tenant sends the connection back to draft and clears its identities and sessions; a new secret or claim does not", async () => {
  const lab = await createSsoLab(harness, world, { slug: "rotate" });
  const { client: owner, connection } = await lab.activeConnection();
  const ana = world.browser();
  expect((await lab.login(ana, connection.id, { sub: "ana", email: "ana@rotate.test" })).status).toBe(302);
  expect((await me(ana)).status).toBe(200);
  const patch = (body: Record<string, unknown>) =>
    owner.request<ConnectionView>("PATCH", `/v1/sso/connections/${connection.id}`, {
      body: { protocol: "oidc", ...body },
    });
  const secret = await patch({
    clientSecret: lab.idp.clientSecret,
    nameClaim: "given_name",
    scopes: ["openid", "email"],
  });
  expect([secret.status, secret.body.status]).toEqual([200, "active"]);
  expect(await identitiesOf(connection.id)).toHaveLength(1);
  expect((await me(ana)).status).toBe(200);

  const moved = await createTestIdp({ issuer: "https://idp2.rotate.test", now: harness.clock.now });
  world.routes.set("idp2.rotate.test", moved.handle);
  const issuer = await patch({ issuer: moved.issuer, clientId: moved.clientId, clientSecret: moved.clientSecret });
  expect(issuer.status, issuer.text).toBe(200);
  expect([issuer.body.status, issuer.body.isTested]).toEqual(["draft", false]);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
  expect((await me(ana)).status).toBe(401);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "sso.identities_cleared")));
  expect(event?.data).toMatchObject({ connectionId: connection.id, reason: "identity_changed", count: 1 });
});

test("disabling signs out the sessions of the connection and deleting it removes its identities", async () => {
  const lab = await createSsoLab(harness, world, { slug: "off" });
  const { client: owner, connection } = await lab.activeConnection();
  const ana = world.browser();
  await lab.login(ana, connection.id, { sub: "ana", email: "ana@off.test" });
  const disabled = await owner.request<ConnectionView>("POST", `/v1/sso/connections/${connection.id}/disable`);
  expect(disabled.body.status).toBe("disabled");
  expect((await me(ana)).status).toBe(401);
  const refused = await lab.start(world.browser(), { connectionId: connection.id, purpose: "login" });
  expect(refused.response.status).toBe(403);
  const deleted = await owner.request("DELETE", `/v1/sso/connections/${connection.id}`);
  expect(deleted.status).toBe(200);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
});

test("removing a domain from the connection or deleting it clears its identities, and the same subject is then rejected", async () => {
  const lab = await createSsoLab(harness, world, { slug: "loss" });
  const { client: owner, connection } = await lab.activeConnection();
  const ana = world.browser();
  await lab.login(ana, connection.id, { sub: "ana", email: "ana@loss.test" });
  expect(await identitiesOf(connection.id)).toHaveLength(1);
  const removed = await owner.request("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "oidc", domainIds: [] },
  });
  expect(removed.status, removed.text).toBe(200);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
  expect((await me(ana)).status).toBe(401);
  const again = await lab.login(world.browser(), connection.id, { sub: "ana", email: "ana@loss.test" });
  expect(errorOf(again)).toBe("sso_email_not_in_domains");

  await owner.request("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "oidc", domainIds: [lab.domainId] },
  });
  await lab.login(world.browser(), connection.id, { sub: "ana", email: "ana@loss.test" });
  expect(await identitiesOf(connection.id)).toHaveLength(1);
  const admin = await lab.member("admin");
  expect((await admin.browser.request("DELETE", `/v1/domains/${lab.domainId}`)).status).toBe(403);
  const deleted = await owner.request("DELETE", `/v1/domains/${lab.domainId}`);
  expect(deleted.status, deleted.text).toBe(200);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
  expect(await harness.db.select().from(sessions).where(eq(sessions.ssoConnectionId, connection.id))).toHaveLength(0);
});

test("the purge job deletes the expired sign-in requests", async () => {
  const lab = await createSsoLab(harness, world, { slug: "clean" });
  const { connection } = await lab.activeConnection();
  await lab.start(world.browser(), { connectionId: connection.id, purpose: "login" });
  const before = await harness.db
    .select()
    .from(ssoAuthRequests)
    .where(eq(ssoAuthRequests.ssoConnectionId, connection.id));
  expect(before).toHaveLength(2);
  expect((await purgeSsoRequests(harness.deps)).requests).toBe(0);
  harness.clock.advance(11 * 60_000);
  expect((await purgeSsoRequests(harness.deps)).requests).toBeGreaterThanOrEqual(2);
  expect(
    await harness.db.select().from(ssoAuthRequests).where(eq(ssoAuthRequests.ssoConnectionId, connection.id)),
  ).toHaveLength(0);
});

test("the public SSO discovery never names a vendor, and a slug answers the same whether it does not exist, has no SSO or only a draft", async () => {
  const active = await createSsoLab(harness, world, { slug: "disc-active" });
  const { connection } = await active.activeConnection();
  await createSsoLab(harness, world, { slug: "disc-none" });
  const draft = await createSsoLab(harness, world, { slug: "disc-draft" });
  expect((await draft.createConnection(await draft.ownerBrowser())).status).toBe(201);
  const anonymous = world.browser();
  const slugOf = async (vendorId: string) =>
    (await harness.sql<{ slug: string }[]>`select slug from vendors where id = ${vendorId}`)[0]?.slug ?? "";
  const bySlug = (slug: string) => anonymous.request("GET", `/v1/sso/vendors/${slug}`);
  const byEmail = (email: string) => anonymous.request("GET", `/v1/sso/discovery?email=${encodeURIComponent(email)}`);

  const missing = await bySlug("nobody-here");
  expect([missing.status, missing.body]).toEqual([200, { items: [] }]);
  expect((await bySlug(await slugOf(draft.vendorId))).body).toEqual(missing.body);
  expect((await bySlug(await slugOf(active.vendorId))).body).toEqual({
    items: [{ connectionId: connection.id, name: "disc-active SSO" }],
  });
  expect((await byEmail("someone@disc-active.test")).body).toEqual({
    items: [{ connectionId: connection.id, name: "disc-active SSO" }],
  });
  const unknown = await byEmail("someone@disc-nobody.test");
  for (const email of ["someone@disc-none.test", "someone@disc-draft.test"]) {
    expect((await byEmail(email)).body, email).toEqual(unknown.body);
  }
  expect((await byEmail("Someone@EU.Mail.Disc-Active.test")).body).toEqual({
    items: [{ connectionId: connection.id, name: "disc-active SSO" }],
  });
  for (const email of ["someone@xdisc-active.test", "someone@disc-active.test.evil", "someone@test", "someone@"]) {
    expect((await byEmail(email)).body, email).toEqual(unknown.body);
  }
  await harness.sql`update vendors set status = 'deleted' where id = ${active.vendorId}`;
  expect((await byEmail("someone@disc-active.test")).body).toEqual(unknown.body);
});

test("starting SSO answers the same when the connection does not exist, is a draft or belongs to another vendor", async () => {
  const lab = await createSsoLab(harness, world, { slug: "start-draft" });
  const created = await lab.createConnection(await lab.ownerBrowser());
  const outsider = await createSsoLab(harness, world, { slug: "start-outsider" });
  const outsiderClient = await outsider.ownerBrowser();
  const answers = [];
  for (const connectionId of [created.body.id, "sso_01J0000000000000000000000"]) {
    for (const [client, purpose] of [
      [world.browser(), "login"],
      [outsiderClient, "test"],
    ] as const) {
      const { response } = await lab.start(client, { connectionId, purpose });
      answers.push({ purpose, status: response.status, code: codeOf(response) });
    }
  }
  expect(answers.slice(0, 2)).toEqual(answers.slice(2));
  expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
});
