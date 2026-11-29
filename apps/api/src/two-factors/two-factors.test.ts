import { beforeEach, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { notificationEvents, notifications } from "@marquekey/db/notifications";
import { passkeys } from "@marquekey/db/passkeys";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { twoFactors } from "@marquekey/db/two-factors";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { hashSecret } from "@marquekey/platform/secrets";
import { and, eq } from "drizzle-orm";
import { TestBrowser, totpCode, useHarness } from "../infra/testing.ts";
import { sendDueDeliveries } from "../notification-deliveries/notification-deliveries.email.ts";
import { fanOutPendingEvents } from "../notification-deliveries/notification-deliveries.fanout.ts";
import { outboxOf, vendorWith } from "../notifications/test/notifications.lab.ts";
import { RECOVERY_CODES_AAD, recordSecondFactorDisabled } from "./two-factors.service.ts";

const random = seededRandom("two-factors");
const vendorId = fixtureId(random, "ven_");
const harness = useHarness("two_factors");
const _ip = 0;

beforeEach(() => {
  harness.clock.set(new Date());
});

async function signedIn(withTotp: boolean) {
  const user = await harness.createUser({ vendorId, role: "owner", withTotp });
  const { browser } = await harness.signIn(user);
  return { user, browser };
}

function secretOf(totpUri: string) {
  const base32 = new URL(totpUri).searchParams.get("secret") ?? "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32.replace(/=+$/, "")) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2))).toString("utf8");
}

test("a signed-in user turns on the authenticator app and the session gets its second factor", async () => {
  const { user, browser } = await signedIn(false);
  expect((await browser.request("GET", "/v1/users")).json).toMatchObject({ code: "second_factor_required" });
  const enabled = await browser.request("POST", "/v1/auth/two-factor/enable", { password: user.password });
  expect(enabled.status).toBe(200);
  const { totpURI, backupCodes } = enabled.json as { totpURI: string; backupCodes: string[] };
  expect(backupCodes.length).toBeGreaterThan(0);
  const code = await totpCode(secretOf(totpURI), harness.clock.now());
  const verified = await browser.request("POST", "/v1/auth/two-factor/verify-totp", { code });
  expect(verified.status).toBe(200);
  expect((await browser.request("GET", "/v1/users")).status).toBe(200);
  const [row] = await harness.db.select().from(users).where(eq(users.id, user.userId));
  expect(row?.twoFactorEnabled).toBe(true);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "user.second_factor_enabled"), eq(events.actorId, user.userId)));
  expect(recorded).toHaveLength(1);
});

test("the authenticator app cannot be turned off while it is the only second factor", async () => {
  const { user, browser } = await signedIn(true);
  const code = await totpCode(user.totpSecret ?? "", harness.clock.now());
  await browser.request("POST", "/v1/auth/two-factor/verify-totp", { code });
  const disabled = await browser.request("POST", "/v1/auth/two-factor/disable", { password: user.password });
  expect(disabled.status).toBe(403);
  expect(disabled.json).toMatchObject({ code: "second_factor_required" });
});

test("a recovery code signs in once instead of the authenticator app", async () => {
  const { browser } = await signedIn(true);
  const signedIn1 = await browser.request("POST", "/v1/auth/two-factor/verify-backup-code", { code: "recovery01" });
  expect(signedIn1.status).toBe(200);
  expect((await browser.request("GET", "/v1/users")).status).toBe(200);
});

async function pendingSession(userId: string) {
  const headers = await harness.credentialHeaders({
    vendorId,
    mode: "test",
    resellerId: null,
    userId,
    hasSecondFactor: false,
  });
  const call = (method: string, path: string, body?: unknown) =>
    harness.app.request(path, {
      method,
      headers: { ...headers, ...(body !== undefined && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return call;
}

async function addPasskey(userId: string) {
  await harness.db.insert(passkeys).values({
    id: `psk_${userId.slice(4)}`,
    name: "Laptop",
    userId,
    credentialID: `cred-${userId}`,
    publicKey: "AAAA",
    counter: 0,
    deviceType: "multiDevice",
    backedUp: true,
  });
}

test("a password-only session of a passkey user cannot enroll another factor nor open the dashboard", async () => {
  const user = await harness.createUser({ vendorId, role: "owner" });
  await addPasskey(user.userId);
  const call = await pendingSession(user.userId);
  const enable = await call("POST", "/v1/auth/two-factor/enable", { password: user.password });
  expect(enable.status).toBe(403);
  expect(await enable.json()).toMatchObject({ code: "second_factor_required" });
  expect((await call("GET", "/v1/auth/passkey/generate-register-options")).status).toBe(403);
  const me = await call("GET", "/v1/me");
  expect(me.status).toBe(403);
  expect(await me.json()).toMatchObject({ secondFactors: { totp: false, passkey: true } });
  expect((await call("POST", "/v1/sessions/passkey-challenge")).status).toBe(200);
});

test("a social session of a TOTP user goes through the code before enrolling or reading anything", async () => {
  const user = await harness.createUser({ vendorId, role: "owner", withTotp: true });
  const call = await pendingSession(user.userId);
  await harness.db.update(sessions).set({ authMethod: "github" }).where(eq(sessions.userId, user.userId));
  expect((await call("POST", "/v1/auth/two-factor/enable", { password: user.password })).status).toBe(403);
  expect((await call("GET", "/v1/auth/passkey/generate-register-options")).status).toBe(403);
  expect(await (await call("GET", "/v1/sessions")).json()).toMatchObject({ code: "second_factor_required" });
  const step = await call("POST", "/v1/sessions/second-factor", {
    code: await totpCode(user.totpSecret ?? "", harness.clock.now()),
  });
  expect(step.status).toBe(200);
  expect((await call("GET", "/v1/sessions")).status).toBe(200);
});

test("a user with no factor at all reads its profile and enrolment marks the session as verified", async () => {
  const user = await harness.createUser({ vendorId, role: "owner" });
  const call = await pendingSession(user.userId);
  expect((await call("GET", "/v1/me")).status).toBe(200);
  expect((await call("GET", "/v1/users")).status).toBe(403);
  const enabled = await call("POST", "/v1/auth/two-factor/enable", { password: user.password });
  expect(enabled.status).toBe(200);
  const { totpURI } = (await enabled.json()) as { totpURI: string };
  const verified = await call("POST", "/v1/auth/two-factor/verify-totp", {
    code: await totpCode(secretOf(totpURI), harness.clock.now()),
  });
  expect(verified.status).toBe(200);
  const reissued = verified.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-marquekey.session_token="));
  expect(reissued).toBeDefined();
  const cookie = (reissued ?? "").split(";")[0] ?? "";
  const users = await harness.app.request("/v1/users", { headers: { cookie, "marquekey-mode": "test" } });
  expect(users.status).toBe(200);
  const revoked = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "user.sessions_revoked"), eq(events.actorId, user.userId)));
  expect(revoked.length).toBeGreaterThan(0);
});

test("recovery codes are sealed with SecretBox for the instance and bound to their column, and each one works once", async () => {
  const { user, browser } = await signedIn(true);
  const code = await totpCode(user.totpSecret ?? "", harness.clock.now());
  await browser.request("POST", "/v1/auth/two-factor/verify-totp", { code });
  const generated = await browser.request("POST", "/v1/auth/two-factor/generate-backup-codes", {
    password: user.password,
  });
  expect(generated.status).toBe(200);
  const { backupCodes } = generated.json as { backupCodes: string[] };
  const storedRow = async () => {
    const [row] = await harness.db.select().from(twoFactors).where(eq(twoFactors.userId, user.userId));
    return row;
  };
  const stored = async (): Promise<string[]> =>
    JSON.parse(
      await harness.deps.secrets.open(
        harness.db,
        "instance",
        (await storedRow())?.backupCodes ?? "",
        RECOVERY_CODES_AAD,
      ),
    );
  const row = await storedRow();
  expect(RECOVERY_CODES_AAD).toBe("two_factors.backup_codes");
  expect(row?.backupCodes).toMatch(/^v2\.[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  expect(row?.secret).not.toMatch(/^v2\./);
  await expect(
    harness.deps.secrets.open(harness.db, "instance", row?.backupCodes ?? "", "two_factors.secret"),
  ).rejects.toThrow();
  expect(await stored()).toEqual(backupCodes.map((code) => hashSecret(code)));
  for (const code of backupCodes) {
    expect(await stored()).not.toContain(code);
  }
  const first = backupCodes[0] ?? "";
  const other = new TestBrowser(harness.app, "192.0.2.77");
  const login = await other.request("POST", "/v1/auth/sign-in/email", { email: user.email, password: user.password });
  expect(login.status).toBe(200);
  const used = await other.request("POST", "/v1/auth/two-factor/verify-backup-code", { code: first });
  expect(used.status).toBe(200);
  expect(await stored()).toEqual(backupCodes.slice(1).map((code) => hashSecret(code)));
  const again = new TestBrowser(harness.app, "192.0.2.78");
  await again.request("POST", "/v1/auth/sign-in/email", { email: user.email, password: user.password });
  const reused = await again.request("POST", "/v1/auth/two-factor/verify-backup-code", { code: first });
  expect(reused.status).toBe(400);
  expect(reused.json).toMatchObject({ code: "invalid_second_factor" });
  const regenerated = await browser.request("POST", "/v1/auth/two-factor/generate-backup-codes", {
    password: user.password,
  });
  expect(regenerated.status).toBe(200);
  const renewed = (regenerated.json as { backupCodes: string[] }).backupCodes;
  expect(await stored()).toEqual(renewed.map((code) => hashSecret(code)));
});

test("a social session of a TOTP user completes the second factor with a recovery code, once", async () => {
  const user = await harness.createUser({ vendorId, role: "owner", withTotp: true });
  const call = await pendingSession(user.userId);
  await harness.db.update(sessions).set({ authMethod: "github" }).where(eq(sessions.userId, user.userId));
  const refused = await call("POST", "/v1/sessions/second-factor", { code: "wrong-code" });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ code: "invalid_second_factor" });
  const step = await call("POST", "/v1/sessions/second-factor", { code: "recovery01" });
  expect(step.status).toBe(200);
  expect((await call("GET", "/v1/sessions")).status).toBe(200);
  await harness.db.update(sessions).set({ secondFactorAt: null }).where(eq(sessions.userId, user.userId));
  expect((await call("POST", "/v1/sessions/second-factor", { code: "recovery01" })).status).toBe(400);
});

test("turning off the authenticator app tells the owners of the vendor of the member in the bell and by email", async () => {
  const lab = await vendorWith(harness, ["owner", "admin", "developer"]);
  const member = lab.userId("developer");
  const [account] = await harness.db.select({ email: users.email }).from(users).where(eq(users.id, member));
  await recordSecondFactorDisabled(harness.deps, member);
  await fanOutPendingEvents(harness.deps);
  harness.clock.advance(120_000);
  await sendDueDeliveries(harness.deps);
  const inboxOf = (userId: string) =>
    harness.db
      .select({ type: notificationEvents.type, subject: notificationEvents.subjectName })
      .from(notifications)
      .innerJoin(notificationEvents, eq(notificationEvents.id, notifications.notificationEventId))
      .where(eq(notifications.userId, userId));
  expect(await inboxOf(lab.userId("owner"))).toEqual([
    { type: "user.second_factor_disabled", subject: account?.email ?? "" },
  ]);
  expect(await inboxOf(lab.userId("admin"))).toEqual([]);
  const mails = await outboxOf(harness, lab.vendorId);
  expect(mails).toHaveLength(1);
  expect(mails[0]?.mail.subject).toContain("second factor");
  expect(mails[0]?.mail.text).toContain(account?.email ?? "missing");
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, lab.vendorId), eq(events.action, "user.second_factor_disabled")));
  expect(recorded).toHaveLength(1);
});

test("a member of several vendors turning off the app tells the owners of each vendor once, never a deleted one", async () => {
  const home = await vendorWith(harness, ["owner", "developer"]);
  const other = await vendorWith(harness, ["owner"]);
  const deleted = await vendorWith(harness, ["owner"]);
  const member = home.userId("developer");
  for (const [lab, role] of [
    [other, "admin"],
    [deleted, "developer"],
  ] as const) {
    await harness.db.insert(memberships).values({
      id: newId("mem_", harness.clock.now()),
      vendorId: lab.vendorId,
      userId: member,
      role,
    });
  }
  await harness.db.update(vendors).set({ status: "deleted" }).where(eq(vendors.id, deleted.vendorId));
  await recordSecondFactorDisabled(harness.deps, member);
  await fanOutPendingEvents(harness.deps);
  harness.clock.advance(120_000);
  await sendDueDeliveries(harness.deps);
  const typesOf = async (userId: string) =>
    (
      await harness.db
        .select({ vendorId: notificationEvents.vendorId, type: notificationEvents.type })
        .from(notifications)
        .innerJoin(notificationEvents, eq(notificationEvents.id, notifications.notificationEventId))
        .where(eq(notifications.userId, userId))
    ).filter((row) => row.type === "user.second_factor_disabled");
  expect(await typesOf(home.userId("owner"))).toEqual([
    { vendorId: home.vendorId, type: "user.second_factor_disabled" },
  ]);
  expect(await typesOf(other.userId("owner"))).toEqual([
    { vendorId: other.vendorId, type: "user.second_factor_disabled" },
  ]);
  expect(await typesOf(deleted.userId("owner"))).toEqual([]);
  expect(await typesOf(member)).toEqual([]);
  expect(await outboxOf(harness, home.vendorId)).toHaveLength(1);
  expect(await outboxOf(harness, other.vendorId)).toHaveLength(1);
  expect(await outboxOf(harness, deleted.vendorId)).toHaveLength(0);
  const notices = await harness.db
    .select({ vendorId: notificationEvents.vendorId })
    .from(notificationEvents)
    .where(and(eq(notificationEvents.type, "user.second_factor_disabled"), eq(notificationEvents.subjectRef, member)));
  expect(notices.map((row) => row.vendorId).sort()).toEqual([home.vendorId, other.vendorId].sort());
});
