import { beforeEach, expect, test } from "bun:test";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { invitations } from "@marquekey/db/invitations";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { accounts, users } from "@marquekey/db/users";
import { addHours } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { FIXED_NOW, useHarness } from "../../infra/testing.ts";
import { createTestIdp } from "./sso.test-idp.ts";
import { createSsoLab, createSsoWorld, errorOf, type LabBrowser } from "./test/sso.test-lab.ts";

const harness = useHarness("sso_login");
const random = seededRandom("sso:login");
let world: ReturnType<typeof createSsoWorld>;

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

interface Me {
  user: { id: string; email: string };
  session: { id: string; authMethod: string; vendorId: string | null };
}

function me(client: LabBrowser) {
  return client.request<Me>("GET", "/v1/me");
}

function codeOf(response: { body: unknown }) {
  return (response.body as { code?: string } | null)?.code;
}

async function userByEmail(email: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.email, email));
  return user;
}

async function vendorRead(client: LabBrowser) {
  return client.request<{ code?: string; ssoLoginPath?: string }>("GET", "/v1/products", {
    headers: { "marquekey-mode": "test" },
  });
}

async function moveEmail(userId: string, email: string) {
  await harness.db.update(users).set({ email }).where(eq(users.id, userId));
}

test("sso/start answers 200 with the URL of the identity provider, only by a JSON POST with the Origin of the dashboard, and sets the cookie of the flow", async () => {
  const lab = await createSsoLab(harness, world, { slug: "start" });
  const { connection } = await lab.activeConnection();
  const browser = world.browser();
  const started = await lab.start(browser, {
    connectionId: connection.id,
    purpose: "login",
    returnPath: "/dashboard/products",
  });
  expect(started.response.status).toBe(200);
  expect(started.response.headers.get("location")).toBeNull();
  const location = new URL(started.location);
  expect(location.origin).toBe(lab.idp.issuer);
  expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  expect(location.searchParams.get("nonce")).toBeTruthy();
  expect(location.searchParams.get("state") ?? "").toMatch(/^ssi_[0-9A-Z]+\.[\w-]+$/);
  expect(location.searchParams.get("redirect_uri")).toBe(`http://localhost/v1/auth/sso/oidc/callback/${connection.id}`);
  const cookie = started.response.headers.getSetCookie().find((header) => header.startsWith("__Host-marquekey.sso="));
  expect(cookie).toBeTruthy();
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Secure/i);
  expect(cookie).toMatch(/SameSite=Lax/i);
  expect(cookie).toMatch(/Path=\//);

  expect((await browser.request("GET", "/v1/auth/sso/start")).status).toBe(404);
  const foreign = await browser.request("POST", "/v1/auth/sso/start", {
    body: { connectionId: connection.id, purpose: "login" },
    headers: { origin: "https://evil.example" },
  });
  expect(foreign.status).toBeGreaterThanOrEqual(400);
  expect(
    (await browser.request("POST", "/v1/auth/sso/start", { body: { connectionId: connection.id, purpose: "link" } }))
      .status,
  ).toBe(400);
  const form = await browser.request("POST", "/v1/auth/sso/start", {
    form: { connectionId: connection.id, purpose: "login" },
  });
  expect(form.status).toBe(400);
  const absolute = await lab.start(browser, {
    connectionId: connection.id,
    purpose: "login",
    returnPath: "https://evil.example/",
  });
  expect(absolute.response.status).toBe(400);
});

test("a callback without the cookie of the flow, with the cookie of another flow or used twice is rejected", async () => {
  const lab = await createSsoLab(harness, world, { slug: "bind" });
  const { connection } = await lab.activeConnection();
  const victim = world.browser();
  const attacker = world.browser();
  const started = await lab.start(attacker, { connectionId: connection.id, purpose: "login" });
  const callback = lab.idp.authorize(started.location, { sub: "mallory", email: "mallory@bind.test" });
  expect(errorOf(await lab.callback(victim, callback))).toBe("sso_invalid_request");
  expect((await me(victim)).status).toBe(401);

  const first = await lab.start(victim, { connectionId: connection.id, purpose: "login" });
  const second = await lab.start(attacker, { connectionId: connection.id, purpose: "login" });
  const swapped = lab.idp.authorize(second.location, { sub: "mallory", email: "mallory@bind.test" });
  expect(errorOf(await lab.callback(victim, swapped))).toBe("sso_invalid_request");
  const own = lab.idp.authorize(first.location, { sub: "victim", email: "victim@bind.test" });
  const accepted = await lab.callback(victim, own);
  expect(accepted.headers.get("location")).toBe("/dashboard");
  expect(errorOf(await lab.callback(victim, own))).toBe("sso_invalid_request");
});

test("JIT creates a verified user without a password, a viewer of the vendor and its identity, and the session counts as its second factor", async () => {
  const lab = await createSsoLab(harness, world, { slug: "jit" });
  const { connection } = await lab.activeConnection();
  const browser = world.browser();
  const done = await lab.login(
    browser,
    connection.id,
    { sub: "ana-1", email: "Ana@JIT.test" },
    "login",
    "/dashboard/products",
  );
  expect(done.headers.get("location")).toBe("/dashboard/products");
  const session = await me(browser);
  expect(session.body.user.email).toBe("ana@jit.test");
  expect(session.body.session).toMatchObject({ authMethod: "sso", vendorId: lab.vendorId });
  const user = await userByEmail("ana@jit.test");
  expect(user?.emailVerified).toBe(true);
  expect(user?.provisionedByConnectionId).toBe(connection.id);
  expect(
    await harness.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, user?.id ?? "")),
  ).toHaveLength(0);
  const [membership] = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.userId, user?.id ?? ""), eq(memberships.vendorId, lab.vendorId)));
  expect(membership?.role).toBe("viewer");
  const [identity] = await harness.db
    .select()
    .from(ssoIdentities)
    .where(eq(ssoIdentities.userId, user?.id ?? ""));
  expect(identity).toMatchObject({ subject: "ana-1", createdByConnection: true });
  expect(identity?.lastLoginAt).toBeTruthy();
  const actions = (
    await harness.db
      .select({ action: events.action })
      .from(events)
      .where(and(eq(events.vendorId, lab.vendorId), eq(events.actorId, user?.id ?? "")))
  ).map((row) => row.action);
  expect(actions.sort()).toEqual([
    "sso.identity_linked",
    "sso.login",
    "sso.member_added",
    "sso.user_provisioned",
    "user.signed_in",
  ]);
  const [row] = await harness.db.select().from(sessions).where(eq(sessions.id, session.body.session.id));
  expect(row?.secondFactorAt).toBeTruthy();
  expect((await vendorRead(browser)).status).toBe(200);
});

test("the id_token is validated: nonce, iss, aud, azp, alg none, HMAC and a foreign key are rejected without a session; ES256 from the discovery is accepted", async () => {
  const lab = await createSsoLab(harness, world, { slug: "token" });
  const { connection } = await lab.activeConnection();
  const now = Math.floor(FIXED_NOW.getTime() / 1000);
  const cases = [
    { claims: { nonce: "another-nonce" } },
    { claims: { iss: "https://evil.example" } },
    { claims: { aud: "another-client" } },
    { claims: { aud: ["test-client", "another-client"], azp: "another-client" } },
    { claims: { exp: now - 600 } },
    { claims: { iat: now + 3600 } },
    { token: { alg: "none" as const } },
    { token: { alg: "HS256" as const } },
    { token: { isForeignKey: true } },
  ];
  for (const [index, variant] of cases.entries()) {
    const browser = world.browser();
    const done = await lab.login(browser, connection.id, {
      sub: `t-${index}`,
      email: `t${index}@token.test`,
      ...variant,
    });
    expect(errorOf(done), JSON.stringify(variant)).toBe("sso_invalid_response");
    expect((await me(browser)).status).toBe(401);
  }
  expect(
    await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connection.id)),
  ).toHaveLength(0);
  const [stored] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, connection.id));
  expect(
    (stored?.config as { discovery?: { idTokenSigningAlgs: string[] } } | undefined)?.discovery?.idTokenSigningAlgs,
  ).toEqual(["RS256", "ES256"]);
  const elliptic = world.browser();
  const signed = await lab.login(elliptic, connection.id, {
    sub: "t-es256",
    email: "es256@token.test",
    token: { alg: "ES256" },
  });
  expect(signed.headers.get("location"), signed.text).toBe("/dashboard");
  expect((await me(elliptic)).body.user.email).toBe("es256@token.test");
});

test("an email outside the verified domains of the connection is rejected, and a subdomain is inside", async () => {
  const lab = await createSsoLab(harness, world, { slug: "outside" });
  const { connection } = await lab.activeConnection();
  for (const email of ["ana@evil.test", "ana@eviloutside.test", "ana@outside.test.evil.test"]) {
    expect(errorOf(await lab.login(world.browser(), connection.id, { sub: email, email })), email).toBe(
      "sso_email_not_in_domains",
    );
  }
  const subdomain = await lab.login(world.browser(), connection.id, { sub: "eu", email: "ana@eu.outside.test" });
  expect(subdomain.headers.get("location")).toBe("/dashboard");
});

test("email_verified false is rejected; without it or with another email claim nobody is linked or created unless allowMissingEmailVerified", async () => {
  const lab = await createSsoLab(harness, world, { slug: "verify" });
  const { client: owner, connection } = await lab.activeConnection();
  const unverified = await lab.login(world.browser(), connection.id, {
    sub: "u1",
    email: "u1@verify.test",
    claims: { email_verified: false },
  });
  expect(errorOf(unverified)).toBe("sso_email_not_verified");
  const missing = await lab.login(world.browser(), connection.id, {
    sub: "u2",
    email: "u2@verify.test",
    claims: { email_verified: undefined },
  });
  expect(errorOf(missing)).toBe("sso_email_not_verified");
  expect(await userByEmail("u2@verify.test")).toBeUndefined();
  const patch = (body: Record<string, unknown>) =>
    owner.request("PATCH", `/v1/sso/connections/${connection.id}`, { body: { protocol: "oidc", ...body } });
  expect((await patch({ emailClaim: "mail" })).status).toBe(200);
  const otherClaim = await lab.login(world.browser(), connection.id, {
    sub: "u3",
    claims: { mail: "u3@verify.test", email_verified: true },
  });
  expect(errorOf(otherClaim)).toBe("sso_email_not_verified");
  expect((await patch({ allowMissingEmailVerified: true })).status).toBe(200);
  const allowed = await lab.login(world.browser(), connection.id, { sub: "u3", claims: { mail: "u3@verify.test" } });
  expect(allowed.headers.get("location")).toBe("/dashboard");
  expect((await patch({ allowMissingEmailVerified: false })).status).toBe(200);
  const known = await lab.login(world.browser(), connection.id, { sub: "u3", claims: { mail: "u3@verify.test" } });
  expect(known.headers.get("location"), "a known identity does not need email_verified").toBe("/dashboard");
});

test("Google tokens need the hosted domain of the connection, and Entra tokens its tenant and a verified email domain", async () => {
  const lab = await createSsoLab(harness, world, { slug: "accounts" });
  const owner = await lab.ownerBrowser();
  const google = await createTestIdp({ issuer: "https://accounts.google.com", now: harness.clock.now });
  world.routes.set("accounts.google.com", google.handle);
  const created = await lab.createConnection(owner, {
    issuer: google.issuer,
    clientId: google.clientId,
    clientSecret: google.clientSecret,
    tenantRestriction: { hd: "accounts.test" },
  });
  expect(created.status, created.text).toBe(201);
  const testWith = async (idp: typeof google, connectionId: string, claims: Record<string, unknown>) => {
    const started = await lab.start(owner, { connectionId, purpose: "test" });
    const done = await lab.callback(
      owner,
      idp.authorize(started.location, { sub: "g", email: "g@accounts.test", claims }),
    );
    const requestId = new URL(done.headers.get("location") ?? "", "http://localhost").searchParams.get("test") ?? "";
    const result = await owner.request<{ passed: boolean; error: string | null }>(
      "POST",
      `/v1/sso/test-results/${requestId}`,
    );
    return result.body.passed ? "passed" : (result.body.error ?? "");
  };
  expect(await testWith(google, created.body.id, {})).toMatch(/Google Workspace/);
  expect(await testWith(google, created.body.id, { hd: "gmail.com" })).toMatch(/Google Workspace/);
  expect(await testWith(google, created.body.id, { hd: "accounts.test" })).toBe("passed");

  const tid = "11111111-2222-3333-4444-555555555555";
  const entra = await createTestIdp({
    issuer: `https://login.microsoftonline.com/${tid}/v2.0`,
    now: harness.clock.now,
  });
  world.routes.set("login.microsoftonline.com", entra.handle);
  const microsoft = await lab.createConnection(owner, {
    name: "entra",
    issuer: entra.issuer,
    clientId: entra.clientId,
    clientSecret: entra.clientSecret,
    domainIds: [],
  });
  expect(microsoft.status, microsoft.text).toBe(201);
  expect(
    await testWith(entra, microsoft.body.id, { tid: "99999999-2222-3333-4444-555555555555", xms_edov: true }),
  ).toMatch(/Entra ID tenant/);
  expect(await testWith(entra, microsoft.body.id, { tid })).toMatch(/did not confirm that the domain/);
  expect(await testWith(entra, microsoft.body.id, { tid, xms_edov: true })).toBe("passed");
});

async function invite(owner: LabBrowser, email: string, role: string) {
  const invited = await owner.request("POST", "/v1/invitations", { body: { email, role } });
  expect(invited.status, invited.text).toBe(201);
}

test("with JIT off only a pending invitation lets a new person in, and it is accepted in the same transaction with its role", async () => {
  const lab = await createSsoLab(harness, world, { slug: "nojit" });
  const { client: owner, connection } = await lab.activeConnection({ jitProvisioning: false });
  expect(errorOf(await lab.login(world.browser(), connection.id, { sub: "bea", email: "bea@nojit.test" }))).toBe(
    "sso_invitation_required",
  );
  expect(await userByEmail("bea@nojit.test")).toBeUndefined();
  await invite(owner, "bea@nojit.test", "admin");
  const accepted = await lab.login(world.browser(), connection.id, { sub: "bea", email: "bea@nojit.test" });
  expect(accepted.headers.get("location")).toBe("/dashboard");
  const bea = await userByEmail("bea@nojit.test");
  const [membership] = await harness.db
    .select()
    .from(memberships)
    .where(eq(memberships.userId, bea?.id ?? ""));
  expect(membership?.role).toBe("admin");
  const [invitation] = await harness.db.select().from(invitations).where(eq(invitations.email, "bea@nojit.test"));
  expect(invitation?.acceptedAt).toBeTruthy();
});

test("with JIT on, a pending invitation of the vendor is accepted with its role instead of joining as viewer", async () => {
  const lab = await createSsoLab(harness, world, { slug: "jitinv" });
  const { client: owner, connection } = await lab.activeConnection();
  await invite(owner, "cleo@jitinv.test", "developer");
  const done = await lab.login(world.browser(), connection.id, { sub: "cleo", email: "cleo@jitinv.test" });
  expect(done.headers.get("location")).toBe("/dashboard");
  const cleo = await userByEmail("cleo@jitinv.test");
  const [membership] = await harness.db
    .select()
    .from(memberships)
    .where(eq(memberships.userId, cleo?.id ?? ""));
  expect(membership?.role).toBe("developer");
});

test("a deactivated user takes no membership", async () => {
  const lab = await createSsoLab(harness, world, { slug: "inactive" });
  const { connection } = await lab.activeConnection();
  await lab.login(world.browser(), connection.id, { sub: "cid", email: "cid@inactive.test" });
  const cid = await userByEmail("cid@inactive.test");
  await harness.db
    .update(users)
    .set({ deactivatedAt: FIXED_NOW })
    .where(eq(users.id, cid?.id ?? ""));
  await harness.db.delete(memberships).where(eq(memberships.userId, cid?.id ?? ""));
  expect(errorOf(await lab.login(world.browser(), connection.id, { sub: "cid", email: "cid@inactive.test" }))).toBe(
    "forbidden",
  );
  expect(
    await harness.db
      .select()
      .from(memberships)
      .where(eq(memberships.userId, cid?.id ?? "")),
  ).toHaveLength(0);
});

test("an unverified account with the same email loses its credentials and sessions and becomes the account of the person", async () => {
  const lab = await createSsoLab(harness, world, { slug: "claim" });
  const { connection } = await lab.activeConnection();
  const squatter = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "owner" });
  await moveEmail(squatter.userId, "eve@claim.test");
  await harness.db.update(users).set({ emailVerified: false }).where(eq(users.id, squatter.userId));
  const done = await lab.login(world.browser(), connection.id, { sub: "eve", email: "eve@claim.test" });
  expect(done.headers.get("location")).toBe("/dashboard");
  const eve = await userByEmail("eve@claim.test");
  expect(eve).toMatchObject({ id: squatter.userId, emailVerified: true, provisionedByConnectionId: connection.id });
  expect(await harness.db.select().from(accounts).where(eq(accounts.userId, squatter.userId))).toHaveLength(0);
});

test("a verified account with a password or another vendor is linked only after confirming with its own method", async () => {
  const lab = await createSsoLab(harness, world, { slug: "link" });
  const { connection } = await lab.activeConnection();
  const fay = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  await moveEmail(fay.userId, "fay@link.test");
  const browser = world.browser();
  const pending = await lab.login(browser, connection.id, { sub: "fay-sso", email: "fay@link.test" });
  const location = pending.headers.get("location") ?? "";
  expect(location).toMatch(/^\/dashboard\/sso\/link\?request=ssi_/);
  const requestId = new URL(location, "http://localhost").searchParams.get("request") ?? "";
  expect(await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.userId, fay.userId))).toHaveLength(0);
  expect((await me(browser)).status).toBe(401);
  const confirm = (client: LabBrowser) =>
    client.request<{ redirectTo: string }>("POST", "/v1/auth/sso/confirm-link", { body: { requestId } });
  const withCookie = async (client: LabBrowser) => {
    for (const [name, value] of browser.cookies) {
      client.cookies.set(name, value);
    }
    return client;
  };
  const principal = { vendorId: lab.vendorId, mode: "test" as const, resellerId: null, role: "developer" as const };
  const older = await withCookie(
    await world.signedIn({ ...principal, authenticatedAt: new Date(FIXED_NOW.getTime() - 1000) }, fay),
  );
  expect((await confirm(older)).status, "a session older than the link does not confirm it").toBe(403);

  harness.clock.advance(1000);
  const gil = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  expect((await confirm(await withCookie(await world.signedIn(principal, gil)))).status).toBe(403);
  expect((await confirm(await world.signedIn(principal, fay))).status, "another browser does not confirm it").toBe(400);

  const own = await withCookie(await world.signedIn(principal, fay));
  const passwordSession = (await me(own)).body.session.id;
  const confirmed = await confirm(own);
  expect(confirmed.status, confirmed.text).toBe(200);
  expect(confirmed.body.redirectTo).toBe("/dashboard");
  const after = await me(own);
  expect(after.body.session.authMethod).toBe("sso");
  expect(after.body.user.id).toBe(fay.userId);
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, passwordSession))).toHaveLength(0);
  const [identity] = await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.userId, fay.userId));
  expect(identity).toMatchObject({ subject: "fay-sso", createdByConnection: false });
  expect((await confirm(own)).status, "the link is used once").toBe(403);

  const hal = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "viewer" });
  await moveEmail(hal.userId, "hal@link.test");
  await harness.db.delete(accounts).where(eq(accounts.userId, hal.userId));
  const outside = await lab.login(world.browser(), connection.id, { sub: "hal", email: "hal@link.test" });
  expect(outside.headers.get("location") ?? "").toMatch(/^\/dashboard\/sso\/link\?request=/);
});

test("an account without credentials and nothing outside the vendor is linked directly, and a new subject relinks it", async () => {
  const lab = await createSsoLab(harness, world, { slug: "direct" });
  const { connection } = await lab.activeConnection();
  const id = fixtureId(random, "usr_");
  await harness.db.insert(users).values({ id, name: "Ida", email: "ida@direct.test", emailVerified: true });
  expect(
    (await lab.login(world.browser(), connection.id, { sub: "ida-1", email: "ida@direct.test" })).headers.get(
      "location",
    ),
  ).toBe("/dashboard");
  expect(
    (await lab.login(world.browser(), connection.id, { sub: "ida-2", email: "ida@direct.test" })).headers.get(
      "location",
    ),
  ).toBe("/dashboard");
  const identities = await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.userId, id));
  expect(identities.map((identity) => identity.subject)).toEqual(["ida-2"]);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "sso.identity_relinked")));
  expect(event?.data).toMatchObject({ userId: id, fromSubject: "ida-1", toSubject: "ida-2" });
});

test("with the session of another person in the browser, the login asks first and confirming uses the stored result", async () => {
  const lab = await createSsoLab(harness, world, { slug: "swap" });
  const { connection } = await lab.activeConnection();
  const browser = await lab.ownerBrowser();
  const ownerSession = (await me(browser)).body.session.id;
  const asked = await lab.login(browser, connection.id, { sub: "jo", email: "jo@swap.test" });
  const location = asked.headers.get("location") ?? "";
  expect(location).toMatch(/^\/dashboard\/sso\/confirm\?request=ssi_/);
  expect((await me(browser)).body.user.id).toBe(lab.owner.userId);
  expect(await userByEmail("jo@swap.test")).toBeUndefined();
  const requestId = new URL(location, "http://localhost").searchParams.get("request") ?? "";
  expect((await world.browser().request("POST", `/v1/auth/sso/complete/${requestId}`, { body: {} })).status).toBe(400);
  const completed = await browser.request<{ redirectTo: string }>("POST", `/v1/auth/sso/complete/${requestId}`, {
    body: {},
  });
  expect(completed.status, completed.text).toBe(200);
  expect(completed.body.redirectTo).toBe("/dashboard");
  expect((await me(browser)).body.user.email).toBe("jo@swap.test");
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, ownerSession))).toHaveLength(0);
  expect((await browser.request("POST", `/v1/auth/sso/complete/${requestId}`, { body: {} })).status).toBe(400);
  expect(lab.idp.requests.filter((request) => request === "POST /token")).toHaveLength(2);
});

test("an SSO session works only in the vendor of its connection", async () => {
  const lab = await createSsoLab(harness, world, { slug: "scope" });
  const { connection } = await lab.activeConnection();
  const browser = world.browser();
  await lab.login(browser, connection.id, { sub: "kim", email: "kim@scope.test" });
  const kim = await userByEmail("kim@scope.test");
  const other = await createSsoLab(harness, world, { slug: "scope-other" });
  const membershipId = fixtureId(random, "mem_");
  await harness.db
    .insert(memberships)
    .values({ id: membershipId, vendorId: other.vendorId, userId: kim?.id ?? "", role: "admin" });
  expect((await vendorRead(browser)).status).toBe(200);
  const moved = await browser.request("POST", "/v1/sessions/select-vendor", { body: { membershipId } });
  expect([moved.status, codeOf(moved)]).toEqual([403, "own_login_required"]);
  expect((await vendorRead(browser)).status).toBe(200);
});

test("an SSO session changes no credentials of a person who has a password; the person the connection created can", async () => {
  const lab = await createSsoLab(harness, world, { slug: "creds" });
  const { connection } = await lab.activeConnection();
  const lou = world.browser();
  await lab.login(lou, connection.id, { sub: "lou", email: "lou@creds.test" });
  expect((await lou.request("POST", "/v1/auth/two-factor/enable", { body: {} })).status).not.toBe(403);

  const mia = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  await moveEmail(mia.userId, "mia@creds.test");
  await harness.db.insert(ssoIdentities).values({
    vendorId: lab.vendorId,
    ssoConnectionId: connection.id,
    subject: "mia",
    userId: mia.userId,
    createdByConnection: false,
  });
  const miaBrowser = world.browser();
  await lab.login(miaBrowser, connection.id, { sub: "mia", email: "mia@creds.test" });
  expect((await me(miaBrowser)).body.session.authMethod).toBe("sso");
  const changed = await miaBrowser.request("POST", "/v1/auth/change-password", {
    body: { currentPassword: mia.password, newPassword: "another-password-1" },
  });
  expect([changed.status, codeOf(changed)]).toEqual([403, "reauth_required"]);
});

test("SSO required: a password session gets sso_required in the vendor and keeps working elsewhere; an SSO session and the owner enter", async () => {
  const lab = await createSsoLab(harness, world, { slug: "must" });
  const owner = await lab.ownerBrowser();
  const policy = (client: LabBrowser, ssoRequired: boolean) =>
    client.request("PUT", "/v1/auth-policy", {
      body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired },
    });
  const early = await policy(owner, true);
  expect([early.status, codeOf(early)]).toEqual([409, "sso_connection_required"]);
  const { connection } = await lab.activeConnection();
  const turnedOn = await policy(await lab.ownerBrowser(), true);
  expect(turnedOn.status, turnedOn.text).toBe(200);

  const nia = await lab.member("developer");
  await moveEmail(nia.user.userId, "nia@must.test");
  const required = await vendorRead(nia.browser);
  expect([required.status, codeOf(required)]).toEqual([403, "sso_required"]);
  expect(required.body.ssoLoginPath).toMatch(/^\/dashboard\/sso\//);
  const other = await createSsoLab(harness, world, { slug: "must-other" });
  await harness.db.insert(memberships).values({
    id: fixtureId(random, "mem_"),
    vendorId: other.vendorId,
    userId: nia.user.userId,
    role: "developer",
  });
  const elsewhere = await world.signedIn(
    { vendorId: other.vendorId, mode: "test", resellerId: null, role: "developer" },
    nia.user,
  );
  expect((await vendorRead(elsewhere)).status).toBe(200);

  const oli = world.browser();
  await lab.login(oli, connection.id, { sub: "oli", email: "oli@must.test" });
  expect((await vendorRead(oli)).status).toBe(200);
  expect((await vendorRead(await lab.ownerBrowser())).status, "the owner is the break-glass").toBe(200);
});

test("SSO required covers only the emails in the domains of the vendor's connections; a member outside them keeps the password", async () => {
  const lab = await createSsoLab(harness, world, { slug: "scoped" });
  await lab.activeConnection();
  const turnedOn = await (await lab.ownerBrowser()).request("PUT", "/v1/auth-policy", {
    body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: true },
  });
  expect(turnedOn.status, turnedOn.text).toBe(200);
  const contractor = await lab.member("developer");
  expect((await vendorRead(contractor.browser)).status).toBe(200);
  await moveEmail(contractor.user.userId, "lee@eu.scoped.test");
  const required = await vendorRead(contractor.browser);
  expect([required.status, codeOf(required)]).toEqual([403, "sso_required"]);
});

test("SSO required also covers the members of the vendor's resellers whose email is in its domains", async () => {
  const lab = await createSsoLab(harness, world, { slug: "resold" });
  await lab.activeConnection();
  const turnedOn = await (await lab.ownerBrowser()).request("PUT", "/v1/auth-policy", {
    body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: true },
  });
  expect(turnedOn.status, turnedOn.text).toBe(200);
  const resellerId = fixtureId(random, "res_");
  const principal = {
    vendorId: lab.vendorId,
    mode: "test",
    resellerId,
    resellerRole: "reseller_admin",
    credential: "cookie",
  } as const;
  const resellerRead = (client: LabBrowser) =>
    client.request<{ code?: string }>("GET", "/v1/customers", { headers: { "marquekey-mode": "test" } });
  const outside = await world.signedIn(principal);
  const first = await resellerRead(outside);
  expect(first.status, first.text).toBe(200);
  const [member] = await harness.db.select().from(resellerMembers).where(eq(resellerMembers.resellerId, resellerId));
  await moveEmail(member?.userId ?? "", "ren@resold.test");
  const required = await resellerRead(outside);
  expect([required.status, codeOf(required)]).toEqual([403, "sso_required"]);
});

test("reauthenticating by SSO needs a fresh auth_time and the same person, and proves it for the actions of the vendor", async () => {
  const lab = await createSsoLab(harness, world, { slug: "reauth" });
  const { connection } = await lab.activeConnection();
  await moveEmail(lab.owner.userId, "owner@reauth.test");
  await harness.db.insert(ssoIdentities).values({
    vendorId: lab.vendorId,
    ssoConnectionId: connection.id,
    subject: "owner-sub",
    userId: lab.owner.userId,
    createdByConnection: false,
  });
  const owner = await world.signedIn(
    { ...lab.ownerPrincipal, authenticatedAt: new Date(FIXED_NOW.getTime() - 60 * 60_000) },
    lab.owner,
  );
  const reauth = (person: { sub: string; ignoresPrompt?: boolean; authTime?: Date }) =>
    lab.login(owner, connection.id, { ...person, email: "owner@reauth.test" }, "reauth", "/dashboard/organization/sso");
  const stranger = await lab.member("admin");
  expect((await lab.start(stranger.browser, { connectionId: connection.id, purpose: "reauth" })).response.status).toBe(
    403,
  );
  const started = await lab.start(owner, { connectionId: connection.id, purpose: "reauth" });
  const location = new URL(started.location);
  expect(location.searchParams.get("prompt")).toBe("login");
  expect(location.searchParams.get("max_age")).toBe("0");
  expect(errorOf(await reauth({ sub: "owner-sub", ignoresPrompt: true, authTime: addHours(FIXED_NOW, -2) }))).toBe(
    "sso_invalid_response",
  );
  expect(errorOf(await reauth({ sub: "someone-else" }))).toBe("forbidden");
  const create = () => lab.createConnection(owner, { name: "second", domainIds: [] });
  expect(codeOf(await create())).toBe("reauth_required");
  const done = await reauth({ sub: "owner-sub" });
  expect(done.headers.get("location")).toBe("/dashboard/organization/sso");
  const [row] = await harness.db
    .select()
    .from(sessions)
    .where(eq(sessions.id, (await me(owner)).body.session.id));
  expect([row?.reauthMethod, row?.authMethod]).toEqual(["sso", "password"]);
  expect((await create()).status).toBe(201);
});

test("two first logins of the same new person at the same time both enter with one account", async () => {
  const lab = await createSsoLab(harness, world, { slug: "twice" });
  const { connection } = await lab.activeConnection();
  const browserA = world.browser();
  const browserB = world.browser();
  const flowA = await lab.start(browserA, { connectionId: connection.id, purpose: "login" });
  const flowB = await lab.start(browserB, { connectionId: connection.id, purpose: "login" });
  const person = { sub: "uma", email: "uma@twice.test" };
  const [a, b] = await Promise.all([
    lab.callback(browserA, lab.idp.authorize(flowA.location, person)),
    lab.callback(browserB, lab.idp.authorize(flowB.location, person)),
  ]);
  expect([a.headers.get("location"), b.headers.get("location")]).toEqual(["/dashboard", "/dashboard"]);
  expect(await harness.db.select().from(users).where(eq(users.email, "uma@twice.test"))).toHaveLength(1);
});

test("reauth without a session does not start, and a link is not confirmed from an SSO session", async () => {
  const lab = await createSsoLab(harness, world, { slug: "noconfirm" });
  const { connection } = await lab.activeConnection();
  expect((await lab.start(world.browser(), { connectionId: connection.id, purpose: "reauth" })).response.status).toBe(
    401,
  );
  const vic = await harness.createUser({ vendorId: lab.vendorId, role: "viewer" });
  await moveEmail(vic.userId, "vic@noconfirm.test");
  const browser = world.browser();
  const pending = await lab.login(browser, connection.id, { sub: "vic-sso", email: "vic@noconfirm.test" });
  const requestId =
    new URL(pending.headers.get("location") ?? "", "http://localhost").searchParams.get("request") ?? "";
  const ssoClient = world.browser();
  await lab.login(ssoClient, connection.id, { sub: "wen", email: "wen@noconfirm.test" });
  expect((await me(ssoClient)).body.session.authMethod).toBe("sso");
  for (const [name, value] of browser.cookies) {
    ssoClient.cookies.set(name, value);
  }
  expect((await ssoClient.request("POST", "/v1/auth/sso/confirm-link", { body: { requestId } })).status).toBe(403);
});

test("a person the connection created never gets a password reset email while the connection exists", async () => {
  const lab = await createSsoLab(harness, world, { slug: "noreset" });
  const { client: owner, connection } = await lab.activeConnection();
  await lab.login(world.browser(), connection.id, { sub: "zoe", email: "zoe@noreset.test" });
  const outbox = async () => (await harness.sql<{ count: string }[]>`select count(*) from email_outbox`)[0]?.count;
  const before = await outbox();
  const asked = await world.browser().request("POST", "/v1/auth/request-password-reset", {
    body: { email: "zoe@noreset.test" },
  });
  expect(asked.status, asked.text).toBe(200);
  expect(await outbox()).toBe(before);
  expect((await owner.request("DELETE", `/v1/sso/connections/${connection.id}`)).status).toBe(200);
  const zoe = await userByEmail("zoe@noreset.test");
  expect(zoe?.provisionedByConnectionId).toBeNull();
});

test("SSO required refuses the password and the pending second factor at sign-in when no membership would let the person in; the owner, another vendor and the operator keep it", async () => {
  const lab = await createSsoLab(harness, world, { slug: "gate" });
  await lab.activeConnection();
  const turnedOn = await (await lab.ownerBrowser()).request("PUT", "/v1/auth-policy", {
    body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: true },
  });
  expect(turnedOn.status, turnedOn.text).toBe(200);
  const signIn = (email: string, password: string) => {
    const browser = world.browser();
    return { browser, reply: browser.request("POST", "/v1/auth/sign-in/email", { body: { email, password } }) };
  };
  const sessionsOf = async (userId: string) =>
    harness.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));

  const pat = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  await moveEmail(pat.userId, "pat@gate.test");
  const refused = signIn("pat@gate.test", pat.password);
  const reply = await refused.reply;
  expect([reply.status, codeOf(reply)]).toEqual([403, "sso_required"]);
  expect((reply.body as { ssoLoginPath?: string }).ssoLoginPath).toMatch(/\/sso\//);
  expect(await sessionsOf(pat.userId)).toEqual([]);
  expect((await me(refused.browser)).status).toBe(401);

  const tia = await harness.createUser({ vendorId: lab.vendorId, role: "admin", withTotp: true });
  await moveEmail(tia.userId, "tia@gate.test");
  const pending = signIn("tia@gate.test", tia.password);
  expect(codeOf(await pending.reply)).toBe("sso_required");
  const verified = await pending.browser.request("POST", "/v1/auth/two-factor/verify-totp", {
    body: { code: "000000" },
  });
  expect(verified.status).not.toBe(200);
  expect(await sessionsOf(tia.userId)).toEqual([]);

  const wrong = await signIn("pat@gate.test", "not the password at all").reply;
  expect([wrong.status, codeOf(wrong)], "a wrong password does not tell whether SSO is required").toEqual([
    401,
    "unauthenticated",
  ]);

  const owner = await signIn(lab.owner.email, lab.owner.password).reply;
  expect(owner.status, "the owner is the break-glass").toBe(200);

  const outside = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  expect((await signIn(outside.email, outside.password).reply).status).toBe(200);

  const other = await createSsoLab(harness, world, { slug: "gate-other" });
  await harness.db.insert(memberships).values({
    id: fixtureId(random, "mem_"),
    vendorId: other.vendorId,
    userId: pat.userId,
    role: "developer",
  });
  expect((await signIn("pat@gate.test", pat.password).reply).status, "another vendor still takes the password").toBe(
    200,
  );
  await harness.db.delete(memberships).where(eq(memberships.userId, pat.userId));

  const operator = await harness.createUser({ vendorId: lab.vendorId, role: "developer", isOperator: true });
  await moveEmail(operator.userId, "op@gate.test");
  expect((await signIn("op@gate.test", operator.password).reply).status, "the operator keeps the instance").toBe(200);
});

test("SSO required also closes the sessions that do not come from a password: social, CLI and passkey sessions get sso_required in the vendor, and API keys keep working", async () => {
  const lab = await createSsoLab(harness, world, { slug: "ways" });
  await lab.activeConnection();
  const turnedOn = await (await lab.ownerBrowser()).request("PUT", "/v1/auth-policy", {
    body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: true },
  });
  expect(turnedOn.status, turnedOn.text).toBe(200);
  const user = await harness.createUser({ vendorId: lab.vendorId, role: "developer" });
  await moveEmail(user.userId, "kim@ways.test");
  const as = (extra: Partial<Parameters<typeof harness.request>[0] & object>) => ({
    vendorId: lab.vendorId,
    mode: "test" as const,
    resellerId: null,
    role: "developer" as const,
    userId: user.userId,
    ...extra,
  });
  for (const principal of [
    as({ authMethod: "google" }),
    as({ authMethod: "github" }),
    as({ authMethod: "passkey" }),
    as({ credential: "cli" }),
  ]) {
    const read = await harness.request(principal, "GET", "/v1/products", undefined, {
      headers: { "marquekey-mode": "test" },
    });
    expect([read.status, (read.json as { code?: string }).code], JSON.stringify(principal)).toEqual([
      403,
      "sso_required",
    ]);
  }
  const key = await harness.request(as({ credential: "api_key", scopes: ["products:read"] }), "GET", "/v1/products");
  expect(key.status, key.text).toBe(200);
});
