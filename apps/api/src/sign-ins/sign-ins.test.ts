import { beforeEach, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { authPolicies } from "@marquekey/db/auth-policies";
import { emailOutbox } from "@marquekey/db/emails";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { rateLimits } from "@marquekey/db/rate-limits";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { users } from "@marquekey/db/users";
import { SETTINGS } from "@marquekey/platform/settings";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq, inArray } from "drizzle-orm";
import { TestBrowser, useHarness } from "../infra/testing.ts";

const random = seededRandom("sign-ins");
const harness = useHarness("sign_ins");

beforeEach(() => {
  harness.clock.set(new Date());
});

async function signedIn() {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner" });
  const { browser } = await harness.signIn(user);
  const enable = () => browser.request("POST", "/v1/auth/two-factor/enable", { password: user.password });
  return { vendorId, user, enable };
}

test("a session the server already dropped cannot change the factors of its account", async () => {
  const idle = await signedIn();
  await harness.db
    .update(sessions)
    .set({ lastActiveAt: addMinutes(harness.clock.now(), -721) })
    .where(eq(sessions.userId, idle.user.userId));
  expect((await idle.enable()).status).toBe(401);
  const deactivated = await signedIn();
  await harness.db
    .update(users)
    .set({ deactivatedAt: harness.clock.now() })
    .where(eq(users.id, deactivated.user.userId));
  expect((await deactivated.enable()).status).toBe(401);
});

test("the factor routes follow the session policy of the vendor", async () => {
  const { vendorId, user, enable } = await signedIn();
  await harness.db
    .insert(authPolicies)
    .values({ vendorId, sessionMaxAgeHours: null, sessionIdleMinutes: 15, updatedAt: harness.clock.now() });
  await harness.db
    .update(sessions)
    .set({ lastActiveAt: addMinutes(harness.clock.now(), -30) })
    .where(eq(sessions.userId, user.userId));
  const refused = await enable();
  expect(refused.status).toBe(401);
  expect(refused.json).toMatchObject({ code: "unauthenticated" });
});

test("the factor routes follow the session policy of the vendor of a reseller the person belongs to", async () => {
  const { vendorId, user, enable } = await signedIn();
  const resellerId = fixtureId(random, "res_");
  await harness.credentialHeaders({ vendorId, mode: "test", resellerId });
  await harness.db.delete(memberships).where(eq(memberships.userId, user.userId));
  await harness.db
    .insert(resellerMembers)
    .values({ vendorId, resellerId, userId: user.userId, role: "reseller_admin" });
  await harness.db
    .insert(authPolicies)
    .values({ vendorId, sessionMaxAgeHours: null, sessionIdleMinutes: 15, updatedAt: harness.clock.now() });
  await harness.db
    .update(sessions)
    .set({ vendorId: null, lastActiveAt: addMinutes(harness.clock.now(), -30) })
    .where(eq(sessions.userId, user.userId));
  const refused = await enable();
  expect(refused.status).toBe(401);
  expect(refused.json).toMatchObject({ code: "unauthenticated" });
});

test("a fresh session within the policy of its vendor still enrolls a factor", async () => {
  const { vendorId, enable } = await signedIn();
  await harness.db
    .insert(authPolicies)
    .values({ vendorId, sessionMaxAgeHours: null, sessionIdleMinutes: 15, updatedAt: harness.clock.now() });
  expect((await enable()).status).toBe(200);
});

test("an account of an IDN domain signs in and asks for a reset with the domain in Unicode or in punycode", async () => {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner" });
  const local = user.email.slice(0, user.email.indexOf("@"));
  await harness.db
    .update(users)
    .set({ email: `${local}@xn--bcher-kva.de` })
    .where(eq(users.id, user.userId));
  for (const email of [`${local}@b\u00fccher.de`, `${local.toUpperCase()}@XN--BCHER-KVA.DE`]) {
    const { browser, response } = await harness.signIn({ email, password: user.password });
    expect(response.status, response.text).toBe(200);
    expect((await browser.request("GET", "/v1/me")).json).toMatchObject({ user: { id: user.userId } });
    const reset = await browser.request("POST", "/v1/auth/request-password-reset", { email });
    expect(reset.status, reset.text).toBe(200);
  }
});

test("an address the sign-up would not accept is rejected the same way by the password sign-in", async () => {
  const { browser, response } = await harness.signIn({
    email: "jos\u00e9@example.com",
    password: "a long password 12345",
  });
  expect(response.status).toBe(400);
  expect(response.json).toMatchObject({ code: "invalid_request" });
  const reset = await browser.request("POST", "/v1/auth/request-password-reset", { email: "jos\u00e9@example.com" });
  expect(reset.json).toMatchObject({ code: "invalid_request" });
});

async function eventsOf(userId: string) {
  return harness.db
    .select({ vendorId: events.vendorId, action: events.action, data: events.data, ip: events.ipTruncated })
    .from(events)
    .where(and(eq(events.actorId, userId), inArray(events.action, SIGN_IN_ACTIONS)));
}

const SIGN_IN_ACTIONS = ["user.sign_in_failed", "user.locked_out", "user.signed_in"];

test("failed sign-ins, the lockout and a sign-in leave one event per vendor of the person, with the truncated IP", async () => {
  const vendorA = fixtureId(random, "ven_");
  const vendorB = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId: vendorA, role: "owner" });
  await harness.createUser({ vendorId: vendorB, role: "owner" });
  await harness.db
    .insert(memberships)
    .values({ id: fixtureId(random, "mem_"), vendorId: vendorB, userId: user.userId, role: "viewer" });
  const browser = new TestBrowser(harness.app, "192.0.2.77");
  const signIn = (password: string) =>
    browser.request("POST", "/v1/auth/sign-in/email", { email: user.email, password });
  const signedIn = await signIn(user.password);
  expect(signedIn.status).toBe(200);
  const success = await eventsOf(user.userId);
  expect(success.map((event) => event.vendorId).sort()).toEqual([vendorA, vendorB].sort());
  expect(success[0]).toMatchObject({ action: "user.signed_in", data: { method: "password" }, ip: "192.0.2.0/24" });
  const attempts = SETTINGS["auth.lockoutAttempts"].default;
  for (let attempt = 0; attempt < attempts; attempt++) {
    expect((await signIn("not the password at all")).status).toBe(401);
  }
  expect((await signIn(user.password)).status).toBe(429);
  const failed = await eventsOf(user.userId);
  const count = (action: string) => failed.filter((event) => event.action === action).length;
  expect(count("user.sign_in_failed")).toBe(attempts * 2);
  expect(count("user.locked_out")).toBe(2);
  expect(count("user.signed_in")).toBe(2);
  expect(failed.find((event) => event.action === "user.locked_out")).toMatchObject({
    data: { step: "sign_in", lockedUntil: expect.any(String) },
    ip: "192.0.2.0/24",
  });
});

test("a failed sign-in of an address without an account only counts in the rate limit", async () => {
  const email = `nobody-${fixtureId(random, "usr_").toLowerCase()}@example.com`;
  const before = await harness.db.select({ id: events.id }).from(events);
  const browser = new TestBrowser(harness.app, "192.0.2.78");
  const response = await browser.request("POST", "/v1/auth/sign-in/email", { email, password: "not a password" });
  expect(response.status).toBe(401);
  expect((await harness.db.select({ id: events.id }).from(events)).length).toBe(before.length);
  const [counter] = await harness.db
    .select()
    .from(rateLimits)
    .where(eq(rateLimits.key, `login:account:${email}`));
  expect(counter).toBeDefined();
});

test("a sign-in ends the password reset links the person asked for before", async () => {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner" });
  const browser = new TestBrowser(harness.app, "192.0.2.79");
  expect((await browser.request("POST", "/v1/auth/request-password-reset", { email: user.email })).status).toBe(200);
  const token = await resetToken(user.email);
  expect((await harness.signIn(user)).response.status).toBe(200);
  const reset = await browser.request("POST", "/v1/auth/reset-password", {
    token,
    newPassword: "a brand new password",
  });
  expect(reset.status).toBe(400);
});

async function resetToken(email: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await harness.db.select().from(emailOutbox);
    for (const row of rows) {
      const payload = JSON.parse(
        await harness.deps.secrets.open(
          harness.db,
          row.vendorId ? { vendorId: row.vendorId } : "instance",
          row.payloadEnc,
          `email_outbox:${row.id}`,
        ),
      ) as { to: string; text: string };
      const token = payload.to === email ? /token=([^&\s]+)/.exec(payload.text)?.[1] : undefined;
      if (token) {
        return token;
      }
    }
    await sleep(20);
  }
  throw new Error("the reset email was not queued");
}
