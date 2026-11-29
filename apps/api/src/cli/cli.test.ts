import { expect, test } from "bun:test";
import { cliLogins } from "@marquekey/db/cli";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { generateSecret } from "@marquekey/platform/secrets";
import { addDays, addHours, addSeconds } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { revokeConnectionSessions } from "../sessions/sessions.service.ts";
import { purgeCliLogins } from "./cli.login.ts";
import { MINIMUM_CLI_VERSION } from "./cli.service.ts";

const random = seededRandom("cli");
const harness = useHarness("cli");
const REPORT = { clientName: "marquekey", clientVersion: "1.2.3", hostname: "laptop", os: "darwin", arch: "arm64" };

interface Started {
  userCode: string;
  verificationUrl: string;
  requestedMode: string;
  expiresAt: string;
  intervalSeconds: number;
}

interface Issued {
  status: string;
  token?: string;
  session?: { id: string; modeMax: string; expiresAt: string };
  code?: string;
}

let address = 0;

function nextIp(): string {
  address += 1;
  return `198.51.${Math.floor(address / 250) % 250}.${(address % 250) + 1}`;
}

function owner(extra: Partial<TestPrincipal> = {}): TestPrincipal {
  return { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, ...extra };
}

function withBearer(token: string, ip = nextIp()) {
  return { headers: { authorization: `Bearer ${token}` }, ip };
}

async function start(extra: Record<string, unknown> = {}, ip = nextIp()) {
  const secret = generateSecret("mk_cld_");
  const response = await harness.request(
    null,
    "POST",
    "/v1/cli-logins",
    { ...REPORT, ...extra },
    withBearer(secret, ip),
  );
  return { secret, response, started: response.json as Started };
}

async function redeem(secret: string) {
  const response = await harness.request(null, "POST", "/v1/cli-logins/token", undefined, withBearer(secret));
  return { status: response.status, body: response.json as Issued };
}

async function signInCli(approver: TestPrincipal, requestedMode: "test" | "live" = "test") {
  const { secret, started } = await start({ requestedMode });
  const approved = await harness.request(approver, "POST", "/v1/cli-logins/approve", { userCode: started.userCode });
  expect(approved.status).toBe(200);
  const issued = await redeem(secret);
  return { token: issued.body.token ?? "", sessionId: issued.body.session?.id ?? "" };
}

function asCli(token: string, mode?: "test" | "live") {
  return (method: string, path: string, body?: unknown) =>
    harness.request(null, method, path, body, {
      headers: { authorization: `Bearer ${token}`, ...(mode ? { "marquekey-mode": mode } : {}) },
      ip: nextIp(),
    });
}

async function eventsOf(action: string, vendorId: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, action), eq(events.vendorId, vendorId)));
}

test("GET /v1/cli answers without a credential and the update check says updates are not set up", async () => {
  const info = await harness.request(null, "GET", "/v1/cli");
  expect(info.status).toBe(200);
  expect(info.json).toEqual({ api: "v1", minimumCliVersion: MINIMUM_CLI_VERSION, install: null });
  expect((await harness.request(null, "GET", "/v1/cli/update")).status).toBe(401);
  const update = await harness.request(owner({ credential: "api_key" }), "GET", "/v1/cli/update");
  expect(update.json).toEqual({
    serverVersion: harness.config.MARQUEKEY_VERSION,
    latest: null,
    reason: "updates_disabled",
  });
});

test("a CLI starts a sign-in with its secret; without one, or with another credential, it is unauthenticated", async () => {
  const { response, started } = await start();
  expect(response.status).toBe(201);
  expect(started.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  expect(started.verificationUrl).toBe(`${harness.config.MARQUEKEY_PUBLIC_URL}/dashboard/cli-login`);
  expect(started.requestedMode).toBe("test");
  expect(started.intervalSeconds).toBe(5);
  const attempts: Record<string, string>[] = [
    {},
    { authorization: "Bearer mk_cs_notalogin" },
    { authorization: "Bearer mk_cld_short" },
  ];
  for (const headers of attempts) {
    const rejected = await harness.request(null, "POST", "/v1/cli-logins", REPORT, { headers, ip: nextIp() });
    expect(rejected.status).toBe(401);
    expect(rejected.json).toMatchObject({ code: "unauthenticated" });
  }
  const [row] = await harness.db
    .select()
    .from(cliLogins)
    .where(eq(cliLogins.userCode, started.userCode.replace("-", "")));
  expect(row?.vendorId).toBeNull();
  expect(row?.ipTruncated).toMatch(/\.0\/24$/);
  expect(row?.secretHash).toMatch(/^[0-9a-f]{64}$/);
});

test("the CLI waits, slows down and gets its session once after the approval", async () => {
  const approver = owner();
  const { secret, started } = await start();
  expect((await redeem(secret)).body).toEqual({ status: "pending" });
  const tooSoon = await redeem(secret);
  expect(tooSoon.status).toBe(429);
  expect(tooSoon.body.code).toBe("slow_down");
  harness.clock.advance(5_000);
  expect((await redeem(secret)).body).toEqual({ status: "pending" });
  const seen = await harness.request(approver, "POST", "/v1/cli-logins/lookup", {
    userCode: started.userCode.toLowerCase(),
  });
  expect(seen.status).toBe(200);
  expect(seen.json).toMatchObject({
    hostname: "laptop",
    clientName: "marquekey",
    requestedMode: "test",
    isOtherIp: true,
  });
  const approvedAt = harness.clock.now();
  const approved = await harness.request(approver, "POST", "/v1/cli-logins/approve", { userCode: started.userCode });
  expect(approved.status).toBe(200);
  harness.clock.advance(10_000);
  const issued = await redeem(secret);
  expect(issued.body.status).toBe("approved");
  expect(issued.body.token).toMatch(/^mk_cs_/);
  expect(issued.body.session).toEqual({
    id: expect.any(String),
    modeMax: "test",
    expiresAt: addDays(approvedAt, 30).toISOString(),
  });
  const [row] = await harness.db
    .select()
    .from(sessions)
    .where(eq(sessions.id, issued.body.session?.id ?? ""));
  expect(row).toMatchObject({
    kind: "cli",
    modeMax: "test",
    vendorId: approver.vendorId,
    userAgent: "marquekey/1.2.3 (darwin/arm64; laptop)",
  });
  expect(row?.cliTokenHash).not.toContain(issued.body.token ?? "");
  expect((await redeem(secret)).body.code).toBe("cli_login_expired");
  const current = await asCli(issued.body.token ?? "")("GET", "/v1/credentials/current");
  expect(current.status).toBe(200);
  expect(current.json).toMatchObject({
    kind: "cli_session",
    vendor: { id: approver.vendorId },
    role: "owner",
    mode: "test",
    modeMax: "test",
    session: { id: issued.body.session?.id },
  });
  const [approval] = await eventsOf("cli.login_approved", approver.vendorId);
  expect(approval?.data).toMatchObject({ clientName: "marquekey", hostname: "laptop", modeMax: "test" });
});

test("approving needs a recent sign-in in both modes, and a live session lasts the live setting", async () => {
  const approver = owner();
  const stale = { ...approver, authenticatedAt: addHours(harness.clock.now(), -1) };
  for (const requestedMode of ["test", "live"] as const) {
    const { started } = await start({ requestedMode });
    const refused = await harness.request(stale, "POST", "/v1/cli-logins/approve", { userCode: started.userCode });
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: "reauth_required" });
  }
  const { secret, started } = await start({ requestedMode: "live" });
  expect(started.requestedMode).toBe("live");
  const approvedAt = harness.clock.now();
  expect(
    (await harness.request(approver, "POST", "/v1/cli-logins/approve", { userCode: started.userCode })).status,
  ).toBe(200);
  const issued = await redeem(secret);
  expect(issued.body.session).toMatchObject({ modeMax: "live", expiresAt: addHours(approvedAt, 12).toISOString() });
  expect((await asCli(issued.body.token ?? "", "live")("GET", "/v1/credentials/current")).json).toMatchObject({
    mode: "live",
    modeMax: "live",
  });
});

test("a test CLI session cannot ask for live mode", async () => {
  const { token } = await signInCli(owner());
  const live = await asCli(token, "live")("GET", "/v1/credentials/current");
  expect(live.status).toBe(403);
  expect(live.json).toMatchObject({ code: "forbidden" });
});

test("only a dashboard cookie looks up, approves or denies; mk_cs_ and API keys get panel_session_required", async () => {
  const approver = owner();
  const { token } = await signInCli(approver, "live");
  const key = await harness.credentialHeaders({ ...approver, credential: "api_key" });
  const { started } = await start();
  for (const authorization of [`Bearer ${token}`, key.authorization ?? ""]) {
    for (const path of ["/v1/cli-logins/lookup", "/v1/cli-logins/approve", "/v1/cli-logins/deny"]) {
      const answer = await harness.request(
        null,
        "POST",
        path,
        { userCode: started.userCode },
        {
          headers: { authorization },
        },
      );
      expect(answer.status).toBe(401);
      expect(answer.json).toMatchObject({ code: "panel_session_required" });
    }
  }
  for (const [method, path] of [
    ["POST", `/v1/products/${fixtureId(random, "prd_")}/modes/live/activate`],
    ["DELETE", `/v1/test-data?product=${fixtureId(random, "prd_")}&confirm=x`],
  ] as const) {
    const answer = await asCli(token, "live")(method, path);
    expect(answer.status).toBe(401);
    expect(answer.json).toMatchObject({ code: "panel_session_required" });
  }
  const [row] = await harness.db
    .select()
    .from(cliLogins)
    .where(eq(cliLogins.userCode, started.userCode.replace("-", "")));
  expect(row?.status).toBe("pending");
});

test("a denied sign-in ends with cli_login_denied and an expired one with cli_login_expired", async () => {
  const approver = owner();
  const denied = await start();
  expect(
    (await harness.request(approver, "POST", "/v1/cli-logins/deny", { userCode: denied.started.userCode })).status,
  ).toBe(200);
  const deniedAnswer = await redeem(denied.secret);
  expect(deniedAnswer.status).toBe(403);
  expect(deniedAnswer.body.code).toBe("cli_login_denied");
  const [denial] = await eventsOf("cli.login_denied", approver.vendorId);
  expect(denial?.data).toMatchObject({ kind: "login", clientName: "marquekey", hostname: "laptop" });
  const old = await start();
  harness.clock.advance(600_001);
  const expired = await redeem(old.secret);
  expect(expired.status).toBe(410);
  expect(expired.body.code).toBe("cli_login_expired");
  const lookup = await harness.request(approver, "POST", "/v1/cli-logins/lookup", { userCode: old.started.userCode });
  expect(lookup.status).toBe(404);
});

test("the dashboard session that approved has to be alive when the CLI redeems", async () => {
  const approver = owner();
  const { secret, started } = await start();
  await harness.request(approver, "POST", "/v1/cli-logins/approve", { userCode: started.userCode });
  const [row] = await harness.db
    .select()
    .from(cliLogins)
    .where(eq(cliLogins.userCode, started.userCode.replace("-", "")));
  await harness.db.delete(sessions).where(eq(sessions.id, row?.approvedSessionId ?? ""));
  expect((await redeem(secret)).body.code).toBe("cli_login_expired");
});

test("a reused secret is refused", async () => {
  const { secret } = await start();
  const again = await harness.request(null, "POST", "/v1/cli-logins", REPORT, withBearer(secret));
  expect(again.status).toBe(400);
});

test("eleven starts from one address or eleven codes from one person in a minute are refused", async () => {
  const ip = nextIp();
  for (let attempt = 0; attempt < 10; attempt++) {
    expect((await start({}, ip)).response.status).toBe(201);
  }
  const limited = await start({}, ip);
  expect(limited.response.status).toBe(429);
  expect(limited.response.json).toMatchObject({ code: "rate_limited" });
  const guesser = owner();
  let last = 0;
  for (let attempt = 0; attempt < 11; attempt++) {
    last = (await harness.request(guesser, "POST", "/v1/cli-logins/lookup", { userCode: "BBBB-BBBB" })).status;
  }
  expect(last).toBe(429);
});

test("the purge removes expired sign-ins and keeps the live ones", async () => {
  const old = await start();
  harness.clock.advance(600_001);
  const fresh = await start();
  await purgeCliLogins(harness.deps);
  const left = (await harness.db.select().from(cliLogins)).map((row) => row.userCode);
  expect(left).toContain(fresh.started.userCode.replace("-", ""));
  expect(left).not.toContain(old.started.userCode.replace("-", ""));
});

test("the current credential of an API key and of a dashboard session; without one it is 401", async () => {
  const principal = owner();
  const key = await harness.request({ ...principal, credential: "api_key" }, "GET", "/v1/credentials/current");
  expect(key.status).toBe(200);
  expect(key.json).toMatchObject({
    kind: "api_key",
    vendor: { id: principal.vendorId },
    role: "owner",
    mode: "test",
    modeMax: null,
    serverVersion: harness.config.MARQUEKEY_VERSION,
    expiresAt: null,
    keyDetail: { name: "harness", expiresAt: null },
  });
  expect(key.json).not.toHaveProperty("session");
  const panel = await harness.request(principal, "GET", "/v1/credentials/current");
  expect(panel.json).toMatchObject({ kind: "session", session: { authMethod: "password" } });
  const nobody = await harness.request(null, "GET", "/v1/credentials/current");
  expect(nobody.status).toBe(401);
  expect(nobody.json).toMatchObject({ code: "unauthenticated" });
});

test("a CLI session works by bearer without Origin and says when it goes idle", async () => {
  const { token } = await signInCli(owner());
  const current = await asCli(token)("GET", "/v1/credentials/current");
  expect(current.status).toBe(200);
  expect(current.json).toMatchObject({ session: { idleExpiresAt: addDays(harness.clock.now(), 7).toISOString() } });
});

test("a CLI session lives 30 days and 7 idle, and the settings change both", async () => {
  const principal = owner();
  const { token } = await signInCli(principal);
  const call = asCli(token);
  const start = harness.clock.now();
  for (let day = 6; day <= 29; day += 6) {
    harness.clock.set(addDays(start, day));
    expect((await call("GET", "/v1/credentials/current")).status).toBe(200);
  }
  harness.clock.set(addSeconds(addDays(start, 30), 60));
  expect((await call("GET", "/v1/credentials/current")).status).toBe(401);
  harness.clock.set(start);
  const idle = await signInCli(principal);
  harness.clock.set(addSeconds(addDays(start, 7), 60));
  expect((await asCli(idle.token)("GET", "/v1/credentials/current")).status).toBe(401);
  harness.clock.set(start);
  const operator = owner({ isOperator: true });
  const changed = await harness.request(operator, "PATCH", "/v1/settings/instance", {
    changes: [{ name: "cli.sessionIdleDays", value: 1 }],
  });
  const short = await signInCli(principal);
  harness.clock.set(addSeconds(addDays(start, 1), 60));
  const afterADay = await asCli(short.token)("GET", "/v1/credentials/current");
  expect([changed.status, afterADay.status]).toEqual([200, 401]);
});

test("signing out deletes the CLI session; an API key and a dashboard session are not signed out here", async () => {
  const principal = owner();
  const { token, sessionId } = await signInCli(principal);
  const out = await asCli(token)("DELETE", "/v1/credentials/current");
  expect(out.status).toBe(200);
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, sessionId))).toHaveLength(0);
  expect((await asCli(token)("GET", "/v1/credentials/current")).status).toBe(401);
  const [revoked] = await eventsOf("cli.session_revoked", principal.vendorId);
  expect(revoked?.data).toMatchObject({ sessionId, reason: "logout", modeMax: "test" });
  for (const credential of ["api_key", "cookie"] as const) {
    const refused = await harness.request({ ...principal, credential }, "DELETE", "/v1/credentials/current");
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: "invalid_request" });
  }
});

test("revoking the CLI session in My sessions signs the CLI out", async () => {
  const principal = owner();
  const { token, sessionId } = await signInCli(principal);
  const revoked = await harness.request(principal, "DELETE", `/v1/sessions/${sessionId}`);
  expect(revoked.status).toBe(200);
  expect((await asCli(token)("GET", "/v1/credentials/current")).status).toBe(401);
  const [event] = await eventsOf("cli.session_revoked", principal.vendorId);
  expect(event?.data).toMatchObject({ sessionId, reason: "dashboard" });
});

test("a person who loses the membership or a role loses the CLI session at the next request", async () => {
  const principal = owner({ role: "developer" });
  const { token } = await signInCli(principal);
  const call = asCli(token);
  expect((await call("GET", "/v1/credentials/current")).json).toMatchObject({ role: "developer" });
  await harness.db.update(memberships).set({ role: "viewer" }).where(eq(memberships.vendorId, principal.vendorId));
  expect((await call("GET", "/v1/credentials/current")).json).toMatchObject({ role: "viewer" });
  await harness.db.delete(memberships).where(eq(memberships.vendorId, principal.vendorId));
  const gone = await call("GET", "/v1/credentials/current");
  expect(gone.status).toBe(403);
  expect(gone.json).toMatchObject({ code: "forbidden" });
});

interface ReauthRequest {
  id: string;
  confirmationUrl: string;
  expiresAt: string;
  intervalSeconds: number;
}

test("a CLI session reauthenticates through the browser: it asks, the owner confirms with a fresh sign-in and the action goes through", async () => {
  const approver = owner();
  const { token } = await signInCli(approver);
  const target = await signInCli(approver);
  const cli = asCli(token);
  const refused = await cli("DELETE", `/v1/sessions/${target.sessionId}`);
  expect(refused.status).toBe(403);
  expect(refused.json).toMatchObject({ code: "reauth_required" });
  const requested = await cli("POST", "/v1/credentials/current/reauth-requests");
  expect(requested.status).toBe(201);
  const request = requested.json as ReauthRequest;
  expect(request.confirmationUrl).toBe(`${harness.config.MARQUEKEY_PUBLIC_URL}/dashboard/cli-reauth/${request.id}`);
  expect(request.intervalSeconds).toBeGreaterThan(0);
  expect((await cli("GET", "/v1/credentials/current")).json).toMatchObject({ session: { pendingReauth: true } });
  const shown = await harness.request(approver, "GET", `/v1/cli-logins/${request.id}`);
  expect(shown.json).toMatchObject({ hostname: "laptop", clientName: "marquekey", os: "darwin" });
  const stranger = owner();
  expect((await harness.request(stranger, "GET", `/v1/cli-logins/${request.id}`)).json).toMatchObject({
    code: "forbidden",
  });
  expect((await harness.request(stranger, "POST", `/v1/cli-logins/${request.id}/confirm`)).status).toBe(403);
  const byCli = await cli("POST", `/v1/cli-logins/${request.id}/confirm`);
  expect(byCli.json).toMatchObject({ code: "panel_session_required" });
  const stale = { ...approver, authenticatedAt: addHours(harness.clock.now(), -1) };
  const tooOld = await harness.request(stale, "POST", `/v1/cli-logins/${request.id}/confirm`);
  expect(tooOld.json).toMatchObject({ code: "reauth_required" });
  const social = { ...approver, authMethod: "github" as const, authenticatedAt: addHours(harness.clock.now(), -1) };
  expect((await harness.request(social, "POST", `/v1/cli-logins/${request.id}/confirm`)).status).toBe(403);
  expect((await cli("DELETE", `/v1/sessions/${target.sessionId}`)).status).toBe(403);
  const confirmed = await harness.request(approver, "POST", `/v1/cli-logins/${request.id}/confirm`);
  expect(confirmed.status).toBe(200);
  const now = (await cli("GET", "/v1/credentials/current")).json as {
    session: { pendingReauth: boolean; reauthenticatedAt: string | null };
  };
  expect(now.session.pendingReauth).toBe(false);
  expect(now.session.reauthenticatedAt).toBe(harness.clock.now().toISOString());
  expect((await cli("DELETE", `/v1/sessions/${target.sessionId}`)).status).toBe(200);
  const [recorded] = await eventsOf("cli.session_reauthenticated", approver.vendorId);
  expect(recorded?.data).toMatchObject({ method: "password" });
  const again = await harness.request(approver, "POST", `/v1/cli-logins/${request.id}/confirm`);
  expect(again.status).toBe(410);
});

test("a denied or expired reauthentication does not reauthenticate, and the dashboard session cannot ask for one", async () => {
  const approver = owner();
  const { token } = await signInCli(approver);
  const cli = asCli(token);
  const first = (await cli("POST", "/v1/credentials/current/reauth-requests")).json as ReauthRequest;
  expect((await harness.request(approver, "POST", `/v1/cli-logins/${first.id}/deny`)).status).toBe(200);
  const [denial] = await eventsOf("cli.login_denied", approver.vendorId);
  expect(denial?.data).toMatchObject({ loginId: first.id, kind: "reauth" });
  expect((await cli("GET", "/v1/credentials/current")).json).toMatchObject({
    session: { pendingReauth: false, reauthenticatedAt: null },
  });
  const afterDeny = await harness.request(approver, "POST", `/v1/cli-logins/${first.id}/confirm`);
  expect(afterDeny.status).toBe(410);
  const second = (await cli("POST", "/v1/credentials/current/reauth-requests")).json as ReauthRequest;
  harness.clock.set(addHours(harness.clock.now(), 1));
  try {
    const expired = await harness.request(
      { ...approver, authenticatedAt: harness.clock.now() },
      "POST",
      `/v1/cli-logins/${second.id}/confirm`,
    );
    expect(expired.json).toMatchObject({ code: "cli_login_expired" });
  } finally {
    harness.clock.set(new Date());
  }
  const fromPanel = await harness.request(approver, "POST", "/v1/credentials/current/reauth-requests");
  expect(fromPanel.status).toBe(400);
  expect(fromPanel.json).toMatchObject({ code: "invalid_request" });
});

test("the code of a reauthentication request cannot be looked up, approved or denied as a sign-in", async () => {
  const approver = owner();
  const { token } = await signInCli(approver);
  await asCli(token)("POST", "/v1/credentials/current/reauth-requests");
  const [row] = await harness.db.select().from(cliLogins).where(eq(cliLogins.kind, "reauth"));
  const code = row?.userCode ?? "";
  expect((await harness.request(approver, "POST", "/v1/cli-logins/lookup", { userCode: code })).status).toBe(404);
  expect((await harness.request(approver, "POST", "/v1/cli-logins/approve", { userCode: code })).status).toBe(404);
});

test("a reseller member approves a test CLI sign-in that acts as its reseller, never one for live", async () => {
  const resellerId = fixtureId(random, "rsl_");
  const member = owner({ resellerId, credential: "cookie", resellerRole: "reseller_admin" });
  const { token } = await signInCli(member, "test");
  const [approval] = await eventsOf("cli.login_approved", member.vendorId);
  expect(approval?.resellerId).toBe(resellerId);
  const listed = await asCli(token)("GET", "/v1/resellers");
  expect(listed.status).toBe(200);
  expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([resellerId]);
  const { started } = await start({ requestedMode: "live" });
  const refused = await harness.request(member, "POST", "/v1/cli-logins/approve", { userCode: started.userCode });
  expect(refused.status).toBe(403);
});

test("a CLI sign-in approved from an SSO session keeps the connection, works and ends with it", async () => {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner" });
  const ssoConnectionId = fixtureId(random, "sso_");
  await harness.db
    .insert(ssoConnections)
    .values({ id: ssoConnectionId, vendorId, protocol: "oidc", name: "Vendor IdP", status: "active", config: {} });
  const { browser } = await harness.signIn(user);
  await harness.db
    .update(sessions)
    .set({ authMethod: "sso", ssoConnectionId, vendorId, idpMfa: true, secondFactorAt: harness.clock.now() })
    .where(eq(sessions.userId, user.userId));
  const { secret, started } = await start();
  expect((await browser.request("POST", "/v1/cli-logins/approve", { userCode: started.userCode })).status).toBe(200);
  const issued = await redeem(secret);
  expect(issued.status).toBe(200);
  const [row] = await harness.db
    .select()
    .from(sessions)
    .where(eq(sessions.id, issued.body.session?.id ?? ""));
  expect(row).toMatchObject({ kind: "cli", authMethod: "sso", ssoConnectionId, idpMfa: true, vendorId });
  expect((await asCli(issued.body.token ?? "")("GET", "/v1/users")).status).toBe(200);
  await harness.db.transaction((tx) => revokeConnectionSessions(tx, ssoConnectionId));
  expect((await asCli(issued.body.token ?? "")("GET", "/v1/users")).status).toBe(401);
});

test("the confirmations a person asks for from the CLI follow their own setting, from any address", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cli.reauthStartsPerPersonPerMinute", value: 3 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 3 } });
  try {
    const { token } = await signInCli(owner());
    const cli = asCli(token);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await cli("POST", "/v1/credentials/current/reauth-requests")).status).toBe(201);
    }
    const limited = await cli("POST", "/v1/credentials/current/reauth-requests");
    expect(limited.status).toBe(429);
    expect(limited.json).toMatchObject({ code: "rate_limited" });
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cli.reauthStartsPerPersonPerMinute"));
  }
});
