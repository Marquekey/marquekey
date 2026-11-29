import { beforeEach, expect, test } from "bun:test";
import { ssoAuthRequests, ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { users } from "@marquekey/db/users";
import { and, eq } from "drizzle-orm";
import { FIXED_NOW, useHarness } from "../../infra/testing.ts";
import type { SamlTamper } from "./sso.test-saml-idp.ts";
import { createSamlLab, createSsoWorld, errorOf, type LabBrowser } from "./test/sso.test-lab.ts";

const harness = useHarness("sso_saml");
const random = seededRandom("sso:saml");
let world: ReturnType<typeof createSsoWorld>;

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

interface Me {
  user: { id: string; email: string };
  session: { id: string; authMethod: string };
}

interface SamlView {
  id: string;
  status: string;
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificates: { pem: string; fingerprint: string }[];
  nameIdFormat: string;
  spEntityId: string;
  spMetadataUrl: string;
  acsUrl: string;
}

function me(client: LabBrowser) {
  return client.request<Me>("GET", "/v1/me");
}

async function identitiesOf(connectionId: string) {
  return harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connectionId));
}

test("a SAML connection is configured from the metadata of the IdP and publishes neutral SP metadata", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlcfg" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  expect(created.status, created.text).toBe(201);
  const view = created.body as unknown as SamlView;
  expect(view).toMatchObject({
    status: "draft",
    idpEntityId: lab.idp.entityId,
    idpSsoUrl: lab.idp.ssoUrl,
    nameIdFormat: "persistent",
  });
  expect(view.idpCertificates).toHaveLength(1);
  expect(view.spEntityId).toBe(`http://localhost/v1/sso/saml/${view.id}/metadata`);
  expect(view.spMetadataUrl).toBe(view.spEntityId);
  expect(view.acsUrl).toBe(`http://localhost/v1/sso/saml/${view.id}/acs`);

  const metadata = await world.browser().request<string>("GET", `/v1/sso/saml/${view.id}/metadata`);
  expect(metadata.status).toBe(200);
  expect(metadata.headers.get("content-type") ?? "").toMatch(/application\/samlmetadata\+xml/);
  expect(metadata.text).toContain(`entityID="${view.spEntityId}"`);
  expect(metadata.text).toContain(`Location="${view.acsUrl}"`);
  expect(metadata.text).toMatch(/WantAssertionsSigned="true"/);
  expect(metadata.text).toMatch(/nameid-format:persistent/);
  expect(metadata.text).not.toMatch(/ServiceName|ContactPerson|AttributeConsumingService/);

  world.routes.set("samlcfg.metadata.test", lab.idp.handle);
  const byUrl = await lab.createConnection(owner, {
    name: "by url",
    idpMetadataXml: undefined,
    idpMetadataUrl: "https://samlcfg.metadata.test/metadata",
    domainIds: [],
  });
  expect(byUrl.status, byUrl.text).toBe(201);
  expect((byUrl.body as unknown as SamlView).idpEntityId).toBe(lab.idp.entityId);
  for (const body of [
    { idpMetadataXml: undefined, idpMetadataUrl: "http://samlcfg.metadata.test/metadata" },
    { idpSsoUrl: "http://saml.samlcfg.test/sso" },
    { idpCertificates: ["not a certificate"] },
    { idpMetadataXml: undefined },
  ]) {
    expect((await lab.createConnection(owner, { ...body, domainIds: [] })).status, JSON.stringify(body)).toBe(400);
  }
  const without = await lab.createConnection(owner, { idpMetadataXml: undefined, domainIds: [] });
  expect(without.status).toBe(400);
  expect(without.body).toMatchObject({ code: "invalid_request", setting: "idpMetadataUrl" });
  expect(without.text).not.toContain("expected string");
  const unusable = await lab.createConnection(owner, {
    idpMetadataXml: '<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata"/>',
    domainIds: [],
  });
  expect(unusable.status).toBe(400);
  expect(unusable.body, unusable.text).toMatchObject({ code: "invalid_request", setting: "idpMetadataXml" });
  expect((await world.browser().request("GET", "/v1/sso/saml/sso_missing/metadata")).status).toBe(404);
});

test("a response or an IdP metadata with a DTD is rejected", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samldtd" });
  const owner = await lab.ownerBrowser();
  const withDtd = await lab.createConnection(owner, { idpMetadataXml: lab.idp.metadataXml(true) });
  expect(withDtd.status, withDtd.text).toBe(400);
  const { connection } = await lab.activeConnection();
  const rejected = await lab.login(
    world.browser(),
    connection.id,
    { nameId: "dtd", email: "dtd@samldtd.test" },
    {
      tamper: { doctype: true },
    },
  );
  expect(errorOf(rejected)).toBe("sso_invalid_response");
});

test("the ACS is outside the Origin check, needs the cookie of its own flow and answers a 303 to complete", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlacs" });
  const { connection } = await lab.activeConnection();
  const victim = world.browser();
  const attacker = world.browser();
  const started = await lab.start(attacker, { connectionId: connection.id, purpose: "login" });
  const cookie = started.response.headers.getSetCookie().find((header) => header.startsWith("__Host-marquekey.sso="));
  expect(cookie ?? "").toMatch(/SameSite=None/i);
  expect(cookie ?? "").toMatch(/Secure/i);
  const location = new URL(started.location);
  expect(`${location.origin}${location.pathname}`).toBe(lab.idp.ssoUrl);
  const request = lab.idp.readRequest(started.location);
  expect(request.relayState.startsWith("ssi_")).toBe(true);
  expect(request.spEntityId).toBe(`http://localhost/v1/sso/saml/${connection.id}/metadata`);
  expect(request.isForceAuthn).toBe(false);

  const answer = lab.idp.respond(started.location, { nameId: "mallory", email: "mallory@samlacs.test" });
  expect(errorOf(await lab.post(victim, answer))).toBe("sso_invalid_request");
  expect((await me(victim)).status).toBe(401);

  const first = await lab.start(victim, { connectionId: connection.id, purpose: "login" });
  const second = await lab.start(attacker, { connectionId: connection.id, purpose: "login" });
  const swapped = lab.idp.respond(second.location, { nameId: "mallory", email: "mallory@samlacs.test" });
  expect(errorOf(await lab.post(victim, swapped))).toBe("sso_invalid_request");

  const own = lab.idp.respond(first.location, { nameId: "vic", email: "vic@samlacs.test" });
  const posted = await lab.post(victim, own);
  expect(posted.status).toBe(303);
  const complete = posted.headers.get("location") ?? "";
  expect(complete).toMatch(/^\/v1\/auth\/sso\/saml\/complete\/ssi_/);
  const [result] = await harness.db
    .select()
    .from(ssoAuthRequests)
    .where(eq(ssoAuthRequests.id, complete.split("/").at(-1) ?? ""));
  expect([result?.resultSubject, result?.resultEmail]).toEqual(["vic", "vic@samlacs.test"]);
  expect(errorOf(await lab.post(victim, own)), "a replayed response finds no request").toBe("sso_invalid_request");
  expect((await world.browser().request("GET", complete)).headers.get("location")).toBe(
    "/dashboard/sso/error?error=sso_invalid_request",
  );
  const done = await victim.request("GET", complete);
  expect([done.status, done.headers.get("location")]).toEqual([302, "/dashboard"]);
  expect((await me(victim)).body.session.authMethod).toBe("sso");
  expect((await victim.request("GET", complete)).headers.get("location")).toBe(
    "/dashboard/sso/error?error=sso_invalid_request",
  );
});

test("JIT by SAML creates the user, the viewer membership and the identity of the NameID, and the test shows the attributes", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samljit" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  const tested = await lab.login(
    owner,
    created.body.id,
    { nameId: "t-1", email: "Tess@SAMLJIT.test", name: "Tess" },
    {
      purpose: "test",
    },
  );
  const requestId = new URL(tested.headers.get("location") ?? "", "http://localhost").searchParams.get("test") ?? "";
  const read = await owner.request<{
    subject: string;
    email: string;
    emailVerified: boolean | null;
    claims: Record<string, unknown>;
  }>("POST", `/v1/sso/test-results/${requestId}`);
  expect(read.status, read.text).toBe(200);
  expect(read.body).toMatchObject({ subject: "t-1", email: "tess@samljit.test", emailVerified: null });
  expect((read.body.claims.attributes as Record<string, string[]>).email).toEqual(["Tess@SAMLJIT.test"]);
  expect(read.body.claims.nameIdFormat).toBe("persistent");
  expect(await harness.db.select().from(users).where(eq(users.email, "tess@samljit.test"))).toHaveLength(0);

  const activated = await owner.request("POST", `/v1/sso/connections/${created.body.id}/activate`);
  expect(activated.status, activated.text).toBe(200);
  const browser = world.browser();
  const done = await lab.login(
    browser,
    created.body.id,
    { nameId: "ana-persistent", email: "ana@samljit.test" },
    { returnPath: "/dashboard/products", tamper: { signature: "both" } },
  );
  expect(done.headers.get("location")).toBe("/dashboard/products");
  const session = await me(browser);
  expect([session.body.user.email, session.body.session.authMethod]).toEqual(["ana@samljit.test", "sso"]);
  const [user] = await harness.db.select().from(users).where(eq(users.email, "ana@samljit.test"));
  expect(user?.provisionedByConnectionId).toBe(created.body.id);
  const [identity] = await harness.db
    .select()
    .from(ssoIdentities)
    .where(eq(ssoIdentities.userId, user?.id ?? ""));
  expect(identity?.subject).toBe("ana-persistent");
});

test("unsigned, foreign-key and SHA-1 assertions, foreign issuers, audiences, destinations and recipients, error statuses, two assertions, expired ones, unknown InResponseTo and a transient NameID are rejected", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlbad" });
  const { connection } = await lab.activeConnection();
  const owner = await lab.ownerBrowser();
  const second = (await lab.createConnection(owner, { name: "second", domainIds: [] })).body as unknown as SamlView;
  const NO_CONFIRMATION = /no bearer SubjectConfirmation/;
  const cases: [string, SamlTamper, RegExp][] = [
    ["unsigned", { signature: "none" }, /Invalid signature/],
    ["foreign key", { signature: "foreign" }, /Invalid signature/],
    ["sha1", { signature: "sha1" }, /rsa-sha1 is not accepted/],
    ["broken signature of the response", { signature: "broken-response" }, /Invalid document signature/],
    ["issuer", { issuer: "https://evil.test/realms/x" }, /Issuer of the response/],
    ["assertion issuer", { assertionIssuer: "https://evil.test/realms/x" }, /Issuer of the assertion/],
    ["audience", { audience: "https://other-sp.test/metadata" }, /audience mismatch/],
    ["audience of another connection", { audience: second.spEntityId }, /audience mismatch/],
    ["destination", { destination: second.acsUrl }, /Destination/],
    ["recipient", { recipient: second.acsUrl }, NO_CONFIRMATION],
    ["status", { status: "urn:oasis:names:tc:SAML:2.0:status:Responder" }, /the status is/],
    ["two assertions", { twoAssertions: true }, /multiple assertions/],
    ["expired confirmation", { subjectExpiresInMs: -180_000 }, NO_CONFIRMATION],
    ["expired conditions", { conditionsExpiresInMs: -180_000 }, /not valid at this time/],
    ["future conditions", { conditionsNotBeforeInMs: 300_000 }, /not valid at this time/],
    ["without conditions", { withoutConditions: true }, /./],
    ["sender-vouches", { confirmationMethod: "urn:oasis:names:tc:SAML:2.0:cm:sender-vouches" }, NO_CONFIRMATION],
    ["unknown InResponseTo of the response", { inResponseTo: "_unknown" }, /does not answer this sign-in request/],
    ["assertion of another request", { assertionInResponseTo: "_another" }, NO_CONFIRMATION],
    ["copied signature", { wrapping: "copied-signature" }, /signature|Referenced|ID cannot/i],
    ["duplicate id", { wrapping: "duplicate-id" }, /signature|Referenced|ID cannot/i],
    ["altered after signing", { wrapping: "altered-after-signing" }, /Invalid signature/],
  ];
  for (const [name, tamper, reason] of cases) {
    const browser = world.browser();
    const response = await lab.login(browser, connection.id, { nameId: "eve", email: "eve@samlbad.test" }, { tamper });
    expect(errorOf(response), name).toBe("sso_invalid_response");
    expect((await me(browser)).status, name).toBe(401);
    const failed = world.logs.filter((entry) => entry.event === "auth.login.failed").at(-1);
    expect(String(failed?.fields.detail), name).toMatch(reason);
  }
  const transient = await lab.login(world.browser(), connection.id, {
    nameId: "t-123",
    nameIdFormat: "transient",
    email: "eve@samlbad.test",
  });
  expect(errorOf(transient)).toBe("sso_invalid_response");
  expect(await harness.db.select().from(users).where(eq(users.email, "eve@samlbad.test"))).toHaveLength(0);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
});

test("without allowMissingEmailVerified linking and relinking ask the person, except the account the connection created", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samllink" });
  const { connection } = await lab.activeConnection();
  const insertUser = async (email: string, provisionedByConnectionId: string | null) => {
    const id = fixtureId(random, "usr_");
    await harness.db.insert(users).values({ id, name: email, email, emailVerified: true, provisionedByConnectionId });
    return id;
  };
  const ida = await insertUser("ida@samllink.test", null);
  const asksIda = await lab.login(world.browser(), connection.id, { nameId: "ida-1", email: "ida@samllink.test" });
  expect(asksIda.headers.get("location") ?? "").toMatch(/^\/dashboard\/sso\/link\?request=ssi_/);
  expect(await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.userId, ida))).toHaveLength(0);

  const sam = await insertUser("sam@samllink.test", connection.id);
  const samLogin = await lab.login(world.browser(), connection.id, { nameId: "sam-1", email: "sam@samllink.test" });
  expect(samLogin.headers.get("location"), "the account created by the connection enters directly").toBe("/dashboard");
  expect(await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.userId, sam))).toHaveLength(1);

  expect(
    (await lab.login(world.browser(), connection.id, { nameId: "jo-1", email: "jo@samllink.test" })).headers.get(
      "location",
    ),
  ).toBe("/dashboard");
  const relinked = await lab.login(world.browser(), connection.id, { nameId: "jo-2", email: "jo@samllink.test" });
  expect(relinked.headers.get("location"), "a JIT user enters although the IdP changed the NameID").toBe("/dashboard");
  const [jo] = await harness.db.select().from(users).where(eq(users.email, "jo@samllink.test"));
  const joIdentities = await harness.db
    .select()
    .from(ssoIdentities)
    .where(eq(ssoIdentities.userId, jo?.id ?? ""));
  expect(joIdentities.map((identity) => identity.subject)).toEqual(["jo-2"]);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "sso.identity_relinked")));
  expect(event?.data).toMatchObject({ userId: jo?.id, fromSubject: "jo-1", toSubject: "jo-2" });

  const kim = await harness.createUser({ vendorId: lab.vendorId, role: "viewer" });
  await harness.db.update(users).set({ email: "kim@samllink.test" }).where(eq(users.id, kim.userId));
  await harness.db.insert(ssoIdentities).values({
    vendorId: lab.vendorId,
    ssoConnectionId: connection.id,
    subject: "kim-1",
    userId: kim.userId,
    createdByConnection: false,
  });
  const kimRelink = await lab.login(world.browser(), connection.id, { nameId: "kim-2", email: "kim@samllink.test" });
  expect(kimRelink.headers.get("location") ?? "", "another NameID asks the person").toMatch(
    /^\/dashboard\/sso\/link\?request=/,
  );

  const owner = await lab.ownerBrowser();
  const allowed = await owner.request("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "saml", allowMissingEmailVerified: true },
  });
  expect(allowed.status, allowed.text).toBe(200);
  const direct = await lab.login(world.browser(), connection.id, { nameId: "ida-1", email: "ida@samllink.test" });
  expect(direct.headers.get("location")).toBe("/dashboard");
});

test("with the session of another person in the browser, complete asks before replacing it", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlswap" });
  const { connection } = await lab.activeConnection();
  const browser = await lab.ownerBrowser();
  const ownerSession = (await me(browser)).body.session.id;
  const asked = await lab.login(browser, connection.id, { nameId: "lea", email: "lea@samlswap.test" });
  const location = asked.headers.get("location") ?? "";
  expect(location).toMatch(/^\/dashboard\/sso\/confirm\?request=ssi_/);
  expect((await me(browser)).body.user.id).toBe(lab.owner.userId);
  const requestId = new URL(location, "http://localhost").searchParams.get("request") ?? "";
  const completed = await browser.request("POST", `/v1/auth/sso/complete/${requestId}`, { body: {} });
  expect(completed.status, completed.text).toBe(200);
  expect((await me(browser)).body.user.email).toBe("lea@samlswap.test");
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, ownerSession))).toHaveLength(0);
});

test("reauthenticating by SAML sends ForceAuthn and needs an AuthnInstant after the request", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlreauth" });
  const { connection } = await lab.activeConnection();
  await harness.db.update(users).set({ email: "owner@samlreauth.test" }).where(eq(users.id, lab.owner.userId));
  await harness.db.insert(ssoIdentities).values({
    vendorId: lab.vendorId,
    ssoConnectionId: connection.id,
    subject: "owner-nameid",
    userId: lab.owner.userId,
    createdByConnection: false,
  });
  const owner = await world.signedIn(
    { ...lab.ownerPrincipal, authenticatedAt: new Date(FIXED_NOW.getTime() - 60 * 60_000) },
    lab.owner,
  );
  const started = await lab.start(owner, { connectionId: connection.id, purpose: "reauth" });
  expect(lab.idp.readRequest(started.location).isForceAuthn).toBe(true);
  const person = { nameId: "owner-nameid", email: "owner@samlreauth.test" };
  const stale = await lab.login(
    owner,
    connection.id,
    { ...person, ignoresForceAuthn: true, authnInstant: new Date(FIXED_NOW.getTime() - 60 * 60_000) },
    { purpose: "reauth" },
  );
  expect(errorOf(stale)).toBe("sso_invalid_response");
  const sessionId = (await me(owner)).body.session.id;
  const [before] = await harness.db.select().from(sessions).where(eq(sessions.id, sessionId));
  expect(before?.reauthenticatedAt).toBeNull();
  const done = await lab.login(owner, connection.id, person, {
    purpose: "reauth",
    returnPath: "/dashboard/organization/sso",
  });
  expect(done.headers.get("location")).toBe("/dashboard/organization/sso");
  const [after] = await harness.db.select().from(sessions).where(eq(sessions.id, sessionId));
  expect(after?.reauthMethod).toBe("sso");
});

test("requireMfaContext marks the MFA of the identity provider from the AuthnContextClassRef", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlmfa" });
  const mfa = "urn:example:mfa";
  const { connection } = await lab.activeConnection({ requireMfaContext: [mfa] });
  const idpMfaOf = async (client: LabBrowser) => {
    const [row] = await harness.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, (await me(client)).body.session.id));
    return row?.idpMfa;
  };
  const withMfa = world.browser();
  await lab.login(withMfa, connection.id, { nameId: "m-1", email: "m1@samlmfa.test", contextClass: mfa });
  expect(await idpMfaOf(withMfa)).toBe(true);
  const withoutMfa = world.browser();
  await lab.login(withoutMfa, connection.id, { nameId: "m-2", email: "m2@samlmfa.test" });
  expect(await idpMfaOf(withoutMfa)).toBe(false);
});

test("a new NameID format or IdP entity id sends the connection back to draft; rotating the certificate does not stop the logins", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlrot" });
  const { connection } = await lab.activeConnection();
  const browser = world.browser();
  await lab.login(browser, connection.id, { nameId: "ro-1", email: "ro@samlrot.test" });
  expect((await me(browser)).status).toBe(200);
  const owner = await lab.ownerBrowser();
  const oldCertificate = lab.idp.certificate();
  const newCertificate = await lab.idp.rotateKey();
  const rotated = await owner.request<SamlView>("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "saml", idpCertificates: [oldCertificate, newCertificate] },
  });
  expect(rotated.status, rotated.text).toBe(200);
  expect([rotated.body.status, rotated.body.idpCertificates.length]).toEqual(["active", 2]);
  const again = world.browser();
  expect(
    (await lab.login(again, connection.id, { nameId: "ro-1", email: "ro@samlrot.test" })).headers.get("location"),
  ).toBe("/dashboard");
  const draft = await owner.request<SamlView>("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "saml", nameIdFormat: "emailAddress" },
  });
  expect([draft.status, draft.body.status]).toEqual([200, "draft"]);
  expect(await identitiesOf(connection.id)).toHaveLength(0);
  expect((await me(again)).status).toBe(401);
  const wrongProtocol = await owner.request("PATCH", `/v1/sso/connections/${connection.id}`, {
    body: { protocol: "oidc", clientId: "x" },
  });
  expect(wrongProtocol.status).toBe(400);
});

test("a failed test shows its reason to the owner, and a test validated before an identity change does not mark the connection", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samltest" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  const failed = await lab.login(
    owner,
    created.body.id,
    { nameId: "t-1", email: "t@samltest.test" },
    {
      purpose: "test",
      tamper: { signature: "sha1" },
    },
  );
  const failedId = new URL(failed.headers.get("location") ?? "", "http://localhost").searchParams.get("test") ?? "";
  const read = await owner.request<{ passed: boolean; error: string | null; subject: string | null }>(
    "POST",
    `/v1/sso/test-results/${failedId}`,
  );
  expect(read.status, read.text).toBe(200);
  expect([read.body.passed, read.body.subject]).toEqual([false, null]);
  expect(read.body.error ?? "").toMatch(/rsa-sha1 is not accepted/);

  const started = await lab.start(owner, { connectionId: created.body.id, purpose: "test" });
  const posted = await lab.post(owner, lab.idp.respond(started.location, { nameId: "t-2", email: "t@samltest.test" }));
  const complete = posted.headers.get("location") ?? "";
  expect(complete).toMatch(/^\/v1\/auth\/sso\/saml\/complete\//);
  harness.clock.advance(1000);
  const changed = await owner.request("PATCH", `/v1/sso/connections/${created.body.id}`, {
    body: { protocol: "saml", nameIdFormat: "emailAddress" },
  });
  expect(changed.status, changed.text).toBe(200);
  await owner.request("GET", complete);
  const [row] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, created.body.id));
  expect(row?.lastTestPassedAt).toBeNull();
});

test("the ACS applies sso.flowsPerIpPerMinute like the other steps of the flow", async () => {
  const lab = await createSamlLab(harness, world, { slug: "samlrate" });
  const owner = await lab.ownerBrowser();
  const created = await lab.createConnection(owner);
  const client = world.browser();
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 31; attempt += 1) {
    const posted = await client.request("POST", `/v1/sso/saml/${created.body.id}/acs`, {
      form: { SAMLResponse: "bm90IGEgcmVzcG9uc2U=", RelayState: `req_${attempt}` },
      ip: "198.51.100.77",
    });
    statuses.push(posted.status);
  }
  expect(statuses.slice(0, 30).every((status) => status === 303)).toBe(true);
  expect(statuses[30]).toBe(429);
  const other = await client.request("POST", `/v1/sso/saml/${created.body.id}/acs`, {
    form: { SAMLResponse: "bm90IGEgcmVzcG9uc2U=", RelayState: "req_other" },
    ip: "198.51.100.78",
  });
  expect(other.status).toBe(303);
});
