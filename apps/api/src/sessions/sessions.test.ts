import { beforeEach, expect, test } from "bun:test";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { TestBrowser, type TestPrincipal, totpCode, useHarness } from "../infra/testing.ts";
import { SESSION_COOKIE } from "./sessions.better-auth.ts";

const random = seededRandom("sessions");
const vendorId = fixtureId(random, "ven_");

const harness = useHarness("sessions");

beforeEach(() => {
  harness.clock.set(new Date());
});

let ipCounter = 0;
const browser = () => new TestBrowser(harness.app, `198.51.100.${(ipCounter++ % 250) + 1}`);

async function signIn(withTotp: boolean) {
  const user = await harness.createUser({ vendorId, role: "owner", withTotp });
  const { browser: client, response: first } = await harness.signIn(user);
  return { user, client, first };
}

test("a password sign-in of a user with an authenticator app asks for the code before any session", async () => {
  const { user, client, first } = await signIn(true);
  expect(first.status).toBe(200);
  expect(first.json).toEqual({ twoFactorRedirect: true });
  expect(client.cookie(SESSION_COOKIE)).toBeUndefined();
  const verified = await client.request("POST", "/v1/auth/two-factor/verify-totp", {
    code: await totpCode(user.totpSecret ?? "", harness.clock.now()),
  });
  expect(verified.status).toBe(200);
  expect(verified.json).toEqual({ status: true });
  const me = await client.request("GET", "/v1/me");
  expect(me.status).toBe(200);
  expect(me.json).toMatchObject({ user: { email: user.email }, session: { authMethod: "password" } });
  expect((me.json as { session: { secondFactorAt: string | null } }).session.secondFactorAt).not.toBeNull();
  const users = await client.request("GET", "/v1/users");
  expect(users.status).toBe(200);
});

test("the same code of the authenticator app is not accepted twice", async () => {
  const { user, client } = await signIn(true);
  const code = await totpCode(user.totpSecret ?? "", harness.clock.now());
  expect((await client.request("POST", "/v1/auth/two-factor/verify-totp", { code })).status).toBe(200);
  const other = browser();
  await other.request("POST", "/v1/auth/sign-in/email", { email: user.email, password: user.password });
  const replay = await other.request("POST", "/v1/auth/two-factor/verify-totp", { code });
  expect(replay.status).toBe(400);
  expect(replay.json).toMatchObject({ code: "invalid_second_factor" });
});

test("a user without a second factor signs in but the vendor routes answer second_factor_required", async () => {
  const { client, first } = await signIn(false);
  expect(first.status).toBe(200);
  expect(client.cookie(SESSION_COOKIE)).toBeDefined();
  expect((await client.request("GET", "/v1/me")).status).toBe(200);
  const users = await client.request("GET", "/v1/users");
  expect(users.status).toBe(403);
  expect(users.json).toMatchObject({ code: "second_factor_required" });
});

test("a wrong password is rejected with the same answer as an unknown email and locks the account after the limit", async () => {
  const user = await harness.createUser({ vendorId, role: "viewer" });
  const client = browser();
  const wrong = await client.request("POST", "/v1/auth/sign-in/email", { email: user.email, password: "nope-nope" });
  const unknown = await client.request("POST", "/v1/auth/sign-in/email", {
    email: "nobody@people.test",
    password: "nope-nope",
  });
  expect(wrong.status).toBe(401);
  expect(unknown.status).toBe(401);
  expect(wrong.json).toMatchObject({ code: "unauthenticated" });
  for (let attempt = 0; attempt < 10; attempt++) {
    await browser().request("POST", "/v1/auth/sign-in/email", { email: user.email, password: "nope-nope" });
  }
  const locked = await browser().request("POST", "/v1/auth/sign-in/email", {
    email: user.email,
    password: user.password,
  });
  expect(locked.status).toBe(429);
  expect(locked.json).toMatchObject({ code: "rate_limited" });
});

test("a write with the session cookie from another origin is rejected", async () => {
  const { client } = await signIn(false);
  const response = await client.request("PATCH", "/v1/me", { name: "Other" }, { origin: "https://evil.test" });
  expect(response.status).toBe(403);
});

test("revoking a session needs a recent sign-in and the password confirms it again", async () => {
  const { user, client } = await signIn(false);
  const other = browser();
  await other.request("POST", "/v1/auth/sign-in/email", { email: user.email, password: user.password });
  const listed = (await client.request("GET", "/v1/sessions")).json as { data: { id: string; isCurrent: boolean }[] };
  expect(listed.data).toHaveLength(2);
  const target = listed.data.find((item) => !item.isCurrent)?.id ?? "";
  harness.clock.advance(10 * 60_000);
  const stale = await client.request("DELETE", `/v1/sessions/${target}`);
  expect(stale.status).toBe(403);
  expect(stale.json).toMatchObject({ code: "reauth_required" });
  const wrong = await client.request("POST", "/v1/sessions/reauthenticate", { password: "not-it" });
  expect(wrong.json).toMatchObject({ code: "invalid_password" });
  const reauth = await client.request("POST", "/v1/sessions/reauthenticate", { password: user.password });
  expect(reauth.status).toBe(200);
  expect((await client.request("DELETE", `/v1/sessions/${target}`)).status).toBe(200);
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, target))).toEqual([]);
});

test("a session idle for longer than the setting is deleted and answers 401", async () => {
  const { client } = await signIn(false);
  harness.clock.advance(13 * 3_600_000);
  const response = await client.request("GET", "/v1/me");
  expect(response.status).toBe(401);
});

test("the step-up with the authenticator app marks the second factor of a session that has none", async () => {
  const user = await harness.createUser({ vendorId, role: "owner", withTotp: true });
  const principal = { vendorId, mode: "test" as const, resellerId: null, userId: user.userId, hasSecondFactor: false };
  const before = await harness.request(principal, "GET", "/v1/users");
  expect(before.json).toMatchObject({ code: "second_factor_required" });
  const headers = await harness.credentialHeaders(principal);
  const step = await harness.app.request("/v1/sessions/second-factor", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ code: await totpCode(user.totpSecret ?? "", harness.clock.now()) }),
  });
  expect(step.status).toBe(200);
  const after = await harness.app.request("/v1/users", { headers });
  expect(after.status).toBe(200);
});

test("select-vendor rejects a CLI session or an API key before it reads the body", async () => {
  const cli: TestPrincipal = { vendorId, mode: "test", resellerId: null, credential: "cli" };
  const apiKey: TestPrincipal = { vendorId, mode: "test", resellerId: null, credential: "api_key" };
  for (const principal of [cli, apiKey]) {
    for (const input of [{ membershipId: 7, extra: true }, { membershipId: "mem_unknown" }]) {
      const response = await harness.request(principal, "POST", "/v1/sessions/select-vendor", input);
      expect(response.status, response.text).toBe(401);
      expect(response.json).toMatchObject({ code: "panel_session_required" });
    }
  }
});
