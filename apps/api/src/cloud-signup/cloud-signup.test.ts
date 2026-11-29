import { expect, test } from "bun:test";
import { productFeatures } from "@marquekey/db/catalog";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { onboardingProgress } from "@marquekey/db/onboarding";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { rateLimits } from "@marquekey/db/rate-limits";
import { instanceSettings } from "@marquekey/db/settings";
import { issuerKeys, roots } from "@marquekey/db/trust";
import { users, verifications } from "@marquekey/db/users";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { addHours } from "@marquekey/platform/time";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createAuthRuntime } from "../infra/auth.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { readSettings } from "../infra/settings.ts";
import { type RouteClient, TestBrowser, useHarness } from "../infra/testing.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { createCloudVendor } from "../vendors/vendors.service.ts";
import { purgeUnverifiedAccounts, TURNSTILE_SECRET, TURNSTILE_VERIFY_URL } from "./cloud-signup.service.ts";

const harness = useHarness("cloud_signup");
const PASSWORD = "a-strong-password-1";
const PASSING_TOKEN = "turnstile-pass";

interface Turnstile {
  calls: URLSearchParams[];
}

const turnstile: Turnstile = { calls: [] };
let client: RouteClient | null = null;
let ipCounter = 0;

function api(): RouteClient {
  if (!client) {
    const fetch: Deps["outbound"]["fetch"] = async (input, init) => {
      if (String(input) !== TURNSTILE_VERIFY_URL) {
        return new Response("", { status: 404 });
      }
      const form = new URLSearchParams(String(init?.body ?? ""));
      turnstile.calls.push(form);
      return Response.json({ success: form.get("response") === PASSING_TOKEN && form.get("secret") === "ts-secret" });
    };
    const base = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch } };
    const deps: Deps = { ...base, auth: createAuthRuntime(base) };
    client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  }
  return client;
}

async function openCloud(options: { withKeys?: boolean } = {}) {
  await seedProfile(harness.deps, "cloud");
  if (options.withKeys === false) {
    return;
  }
  await harness.db
    .insert(instanceSettings)
    .values({ key: "signup.turnstileSiteKey", value: "ts-site", updatedAt: harness.clock.now() })
    .onConflictDoNothing();
  await harness.db.transaction((tx) =>
    writeInstanceSecret(tx, harness.deps, TURNSTILE_SECRET, "ts-secret", harness.clock.now()),
  );
}

function nextIp() {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

function signUp(email: string, extra: Record<string, unknown> = {}, ip = nextIp()) {
  return api().request(
    null,
    "POST",
    "/v1/cloud/signup",
    {
      email,
      password: PASSWORD,
      name: "New Person",
      vendorName: "Acme Tools",
      turnstileToken: PASSING_TOKEN,
      ...extra,
    },
    { ip },
  );
}

async function userByEmail(email: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.email, email));
  return user;
}

async function mailsTo(email: string) {
  const rows = await harness.db
    .select()
    .from(emailOutbox)
    .where(isNull(emailOutbox.vendorId))
    .orderBy(emailOutbox.createdAt, emailOutbox.id);
  const opened = await Promise.all(
    rows.map(async (row) => ({
      createdAt: row.createdAt,
      payload: JSON.parse(
        await harness.deps.secrets.open(harness.db, "instance", row.payloadEnc, `email_outbox:${row.id}`),
      ) as { to: string; subject: string; text: string },
    })),
  );
  return opened.filter((mail) => mail.payload.to === email).map((mail) => mail.payload);
}

async function lastTokenOf(email: string) {
  const mails = await mailsTo(email);
  const texts = mails.map((mail) => /token=(mk_vfy_[A-Za-z0-9_-]+)/.exec(mail.text)?.[1]).filter(Boolean);
  return texts.at(-1) ?? "";
}

function verify(token: string, password = PASSWORD, ip = nextIp()) {
  return api().request(null, "POST", "/v1/cloud/signup/verify", { token, password }, { ip });
}

test("in a self-hosted instance the sign-up routes do not exist", async () => {
  expect((await api().request(null, "GET", "/v1/cloud/signup")).status).toBe(404);
  expect((await signUp("selfhosted@example.test")).status).toBe(404);
  expect((await verify("mk_vfy_x")).status).toBe(404);
  expect(await userByEmail("selfhosted@example.test")).toBeUndefined();
});

test("in cloud without the Turnstile keys sign-up answers 503", async () => {
  await openCloud({ withKeys: false });
  const options = await api().request(null, "GET", "/v1/cloud/signup");
  expect(options.json).toEqual({ isAvailable: false, turnstileSiteKey: null, credentialRules: { minLength: 12 } });
  const response = await signUp("nokeys@example.test");
  expect(response.status).toBe(503);
  expect((response.json as { code: string }).code).toBe("signup_unavailable");
  expect(await userByEmail("nokeys@example.test")).toBeUndefined();
  await openCloud();
  expect((await api().request(null, "GET", "/v1/cloud/signup")).json).toEqual({
    isAvailable: true,
    turnstileSiteKey: "ts-site",
    credentialRules: { minLength: 12 },
  });
});

test("a failed Turnstile check answers captcha_failed and creates nothing", async () => {
  const response = await signUp("robot@example.test", { turnstileToken: "turnstile-fail" });
  expect(response.status).toBe(400);
  expect((response.json as { code: string }).code).toBe("captcha_failed");
  expect(await userByEmail("robot@example.test")).toBeUndefined();
  expect(turnstile.calls.at(-1)?.get("remoteip")).toMatch(/^198\.51\./);
});

test("registering does not sign in and sends a one-time verification link to a page of the dashboard", async () => {
  const response = await signUp("Bruno@Example.TEST.");
  expect(response.status).toBe(202);
  expect(response.json).toEqual({ email: "bruno@example.test" });
  expect(response.headers.getSetCookie()).toEqual([]);
  const user = await userByEmail("bruno@example.test");
  expect(user?.emailVerified).toBe(false);
  const [mail] = await mailsTo("bruno@example.test");
  expect(mail?.text).toMatch(/\/dashboard\/verify-email\?token=mk_vfy_/);
  const token = await lastTokenOf("bruno@example.test");
  for (const row of await harness.db.select().from(verifications)) {
    expect(row.identifier).not.toContain(token);
    expect(row.value).not.toContain(token);
  }
  expect(
    await harness.db
      .select()
      .from(memberships)
      .where(eq(memberships.userId, user?.id ?? "")),
  ).toEqual([]);
});

test("Ana@ACME.com, ana@acme.com. and ana@acme.com are the same user and a broken address is rejected", async () => {
  expect((await signUp("Ana@ACME.com")).status).toBe(202);
  for (const variant of ["ana@acme.com.", "ana@acme.com"]) {
    expect((await signUp(variant)).status).toBe(202);
  }
  expect(await harness.db.select().from(users).where(eq(users.email, "ana@acme.com"))).toHaveLength(1);
  expect((await signUp("ana@ac me.com")).status).toBe(400);
});

test("registering an existing email answers like a new account and warns the owner of the address", async () => {
  const owner = await harness.createUser({ vendorId: harness.principal().vendorId, role: "owner" });
  const existing = await signUp(owner.email);
  const fresh = await signUp("someone-new@example.test");
  expect(existing.status).toBe(fresh.status);
  expect(Object.keys(existing.json as object)).toEqual(Object.keys(fresh.json as object));
  expect((await mailsTo(owner.email)).map((mail) => mail.subject)).toEqual(["You already have an account"]);
});

test("a blocked email domain cannot sign up", async () => {
  const response = await signUp("someone@mailinator.com");
  expect(response.status).toBe(400);
  expect(await userByEmail("someone@mailinator.com")).toBeUndefined();
});

test("an unverified account does not sign in", async () => {
  const browser = new TestBrowser(api().app, nextIp());
  const response = await browser.request("POST", "/v1/auth/sign-in/email", {
    email: "bruno@example.test",
    password: PASSWORD,
    turnstileToken: PASSING_TOKEN,
  });
  expect(response.status).toBe(403);
  expect((response.json as { code: string }).code).toBe("email_not_verified");
});

test("verifying needs the password of the account and a valid link", async () => {
  const token = await lastTokenOf("bruno@example.test");
  const wrong = await verify(token, "someone-elses-password");
  expect(wrong.status).toBe(400);
  expect((wrong.json as { code: string }).code).toBe("invalid_password");
  for (const forged of ["mk_vfy_forged", "not-a-token"]) {
    expect(((await verify(forged)).json as { code: string }).code).toBe("invalid_token");
  }
  expect((await userByEmail("bruno@example.test"))?.emailVerified).toBe(false);
});

test("verifying creates the vendor, its Dev plan, its data key and the example product in test, then sign-in works", async () => {
  const token = await lastTokenOf("bruno@example.test");
  const response = await verify(token);
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
  const body = response.json as { email: string; vendor: { id: string; slug: string }; productId: string };
  expect(body.email).toBe("bruno@example.test");
  expect(body.vendor.slug).toBe("acme-tools");
  const vendorId = body.vendor.id;
  const user = await userByEmail("bruno@example.test");
  expect(user?.emailVerified).toBe(true);
  expect(
    await harness.db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, user?.id ?? ""))),
  ).toEqual([{ role: "owner" }]);
  const [assigned] = await harness.db
    .select({ key: cloudPlans.key, assignedBy: vendorPlans.assignedBy })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, vendorId));
  expect(assigned).toEqual({ key: "dev", assignedBy: "signup" });
  expect(
    await harness.db
      .select({ version: vendorKek.version, status: vendorKek.status })
      .from(vendorKek)
      .where(eq(vendorKek.vendorId, vendorId)),
  ).toEqual([{ version: 1, status: "active" }]);
  const [product] = await harness.db.select().from(products).where(eq(products.vendorId, vendorId));
  expect(product?.id).toBe(body.productId);
  const scope = and(eq(roots.vendorId, vendorId), eq(roots.productId, body.productId));
  expect((await harness.db.select({ mode: roots.mode }).from(roots).where(scope)).map((row) => row.mode)).toEqual([
    "test",
  ]);
  expect(await harness.db.select().from(issuerKeys).where(eq(issuerKeys.vendorId, vendorId))).toHaveLength(1);
  expect(
    (await harness.db.select().from(productFeatures).where(eq(productFeatures.vendorId, vendorId))).length,
  ).toBeGreaterThan(0);
  const ownPlans = await harness.db
    .select({ slug: plans.slug, mode: plans.mode })
    .from(plans)
    .where(and(eq(plans.vendorId, vendorId), eq(plans.isSystem, false)));
  expect(ownPlans).toEqual([{ slug: "pro", mode: "test" }]);
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.vendorId, vendorId));
  expect(license?.mode).toBe("test");
  const [progress] = await harness.db
    .select()
    .from(onboardingProgress)
    .where(eq(onboardingProgress.vendorId, vendorId));
  expect(progress).toMatchObject({
    productId: body.productId,
    template: "open-core",
    step: "product",
    testLicenseId: license?.id,
  });
  const [signedUp] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "vendor.signed_up")));
  expect(signedUp?.data).toMatchObject({ userId: user?.id, plan: "dev", productId: body.productId });

  const browser = new TestBrowser(api().app, nextIp());
  const signIn = await browser.request("POST", "/v1/auth/sign-in/email", {
    email: "bruno@example.test",
    password: PASSWORD,
    turnstileToken: PASSING_TOKEN,
  });
  expect(signIn.status).toBe(200);
  const me = await browser.request("GET", "/v1/me");
  expect((me.json as { vendors: { id: string }[] }).vendors.map((vendor) => vendor.id)).toEqual([vendorId]);

  const again = await verify(token);
  expect((again.json as { code: string }).code).toBe("invalid_token");
});

test("with Turnstile set up, signing in and asking for a password reset need the check and the dashboard gets the site key", async () => {
  const options = await api().request(null, "GET", "/v1/auth-options");
  expect(options.json).toMatchObject({ turnstileSiteKey: "ts-site" });
  const browser = new TestBrowser(api().app, nextIp());
  const signIn = (extra: Record<string, unknown>) =>
    browser.request("POST", "/v1/auth/sign-in/email", { email: "bruno@example.test", password: PASSWORD, ...extra });
  for (const extra of [{}, { turnstileToken: "turnstile-fail" }]) {
    const refused = await signIn(extra);
    expect([refused.status, (refused.json as { code: string }).code]).toEqual([400, "captcha_failed"]);
  }
  expect((await signIn({ turnstileToken: PASSING_TOKEN })).status).toBe(200);
  const reset = (extra: Record<string, unknown>) =>
    api().request(
      null,
      "POST",
      "/v1/auth/request-password-reset",
      { email: "bruno@example.test", ...extra },
      {
        ip: nextIp(),
      },
    );
  expect(((await reset({})).json as { code: string }).code).toBe("captcha_failed");
  expect((await reset({ turnstileToken: PASSING_TOKEN })).status).toBe(200);
  await harness.db.delete(verifications).where(sql`${verifications.identifier} not like 'cloud-signup:%'`);
});

test("signing in checks the limit per IP before Turnstile, so a flood from one address never reaches Turnstile", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "auth.loginPerIpPerMinute", value: 5, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 5 } });
  const browser = new TestBrowser(api().app, nextIp());
  const before = turnstile.calls.length;
  const codes: string[] = [];
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const response = await browser.request("POST", "/v1/auth/sign-in/email", {
      email: "bruno@example.test",
      password: PASSWORD,
      turnstileToken: "turnstile-fail",
    });
    codes.push((response.json as { code: string }).code);
  }
  expect(codes).toEqual([...Array(5).fill("captcha_failed"), "rate_limited", "rate_limited"]);
  expect(turnstile.calls.length - before).toBe(5);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "auth.loginPerIpPerMinute"));
});

test("a sign-up that replaces the password of a pending one warns in the mail, and the failed verify that follows does not lock the account", async () => {
  const email = "dana@example.test";
  expect((await signUp(email)).status).toBe(202);
  const firstToken = await lastTokenOf(email);
  const wrong = await verify(firstToken, "not-the-password-1");
  expect((wrong.json as { code: string }).code).toBe("invalid_password");
  const lockKey = `login:account:${email}`;
  const countOf = async () =>
    (await harness.db.select().from(rateLimits).where(eq(rateLimits.key, lockKey)))[0]?.count ?? 0;
  expect(await countOf()).toBe(1);
  harness.clock.advance(60_000);
  expect((await signUp(email, { password: "an-other-password-2" })).status).toBe(202);
  const mails = await mailsTo(email);
  expect(mails.at(0)?.text).not.toContain("Someone signed up again with this email");
  expect(mails.at(-1)?.text).toContain("Someone signed up again with this email");
  const replaced = await verify(await lastTokenOf(email));
  expect((replaced.json as { code: string }).code).toBe("invalid_password");
  expect(await countOf()).toBe(1);
});

test("a vendor name that is taken gets the next free slug", async () => {
  expect((await signUp("carla@example.test")).status).toBe(202);
  const response = await verify(await lastTokenOf("carla@example.test"));
  expect((response.json as { vendor: { slug: string } }).vendor.slug).toBe("acme-tools-2");
});

test("the sign-up is one transaction: a failure at the end leaves the account unverified and creates nothing", async () => {
  expect((await signUp("dora@example.test", { vendorName: "Dora Labs" })).status).toBe(202);
  const token = await lastTokenOf("dora@example.test");
  await harness.sql.unsafe(`
    create function fail_license_insert() returns trigger language plpgsql as $$
    begin raise exception 'no licenses today'; end $$;
    create trigger fail_license_insert before insert on licenses
    for each row execute function fail_license_insert();
  `);
  try {
    expect((await verify(token)).status).toBe(500);
  } finally {
    await harness.sql.unsafe("drop trigger fail_license_insert on licenses; drop function fail_license_insert();");
  }
  expect((await userByEmail("dora@example.test"))?.emailVerified).toBe(false);
  expect(await harness.db.select().from(vendors).where(eq(vendors.name, "Dora Labs"))).toEqual([]);
  const response = await verify(token);
  expect(response.status).toBe(200);
  expect((response.json as { vendor: { slug: string } }).vendor.slug).toBe("dora-labs");
});

test("an owner of a Dev vendor cannot create another Dev vendor", async () => {
  const user = await userByEmail("bruno@example.test");
  const attempt = harness.db.transaction((tx) =>
    createCloudVendor(harness.deps, tx, { userId: user?.id ?? "", vendorName: "Second" }),
  );
  await expect(attempt).rejects.toMatchObject({ code: "free_vendor_limit" });
  expect(await harness.db.select().from(vendors).where(eq(vendors.name, "Second"))).toEqual([]);
});

test("resend answers the same for any email and sends a new link only to an unverified account", async () => {
  const resend = (email: string) =>
    api().request(null, "POST", "/v1/cloud/signup/resend", { email, turnstileToken: PASSING_TOKEN }, { ip: nextIp() });
  const before = (await mailsTo("ana@acme.com")).length;
  const unverified = await resend("ana@acme.com");
  const verified = await resend("bruno@example.test");
  const unknown = await resend("nobody@example.test");
  expect([unverified.status, verified.status, unknown.status]).toEqual([202, 202, 202]);
  expect((await mailsTo("ana@acme.com")).length).toBe(before + 1);
  expect(await mailsTo("nobody@example.test")).toEqual([]);
  const rows = await harness.db
    .select()
    .from(verifications)
    .where(sql`${verifications.value}::jsonb ->> 'userId' = ${(await userByEmail("ana@acme.com"))?.id ?? ""}`);
  expect(rows).toHaveLength(1);
});

test("failed Turnstile checks do not spend the daily attempts of an email domain", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({
      key: "signup.rateLimits",
      value: { perIpPerHour: 5, perEmailDomainPerDay: 2 },
      updatedAt: harness.clock.now(),
    })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: { perIpPerHour: 5, perEmailDomainPerDay: 2 } } });
  const robots: number[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    robots.push((await signUp(`robot-${attempt}@public-mail.test`, { turnstileToken: "turnstile-fail" })).status);
  }
  expect(robots).toEqual([400, 400, 400]);
  expect((await signUp("person@public-mail.test")).status).toBe(202);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "signup.rateLimits"));
});

test("registering again over an unverified account replaces its password, so whoever reads the email verifies it", async () => {
  expect((await signUp("victim@example.test", { password: "squatter-password-1", vendorName: "Squat" })).status).toBe(
    202,
  );
  harness.clock.advance(60_000);
  expect((await signUp("victim@example.test", { vendorName: "Victim Labs" })).status).toBe(202);
  const token = await lastTokenOf("victim@example.test");
  expect((await verify(token, "squatter-password-1")).status).toBe(400);
  const verified = await verify(token);
  expect(verified.status).toBe(200);
  expect(verified.json).toMatchObject({ email: "victim@example.test", vendor: { name: "Victim Labs" } });
});

test("a password reset token with a value that is not JSON does not break registering again or resending", async () => {
  expect((await signUp("reset-mix@example.test", { vendorName: "Mix Labs" })).status).toBe(202);
  const now = harness.clock.now();
  for (let index = 0; index < 20; index += 1) {
    await harness.db.insert(verifications).values({
      id: `vrf_reset_${index}`,
      identifier: `reset-password:${"a".repeat(8)}${index}`,
      value: `plain-user-id-${index}`,
      expiresAt: addHours(now, 1),
      createdAt: now,
      updatedAt: now,
    });
  }
  expect((await signUp("reset-mix@example.test", { vendorName: "Mix Labs 2" })).status).toBe(202);
  const resend = await api().request(
    null,
    "POST",
    "/v1/cloud/signup/resend",
    { email: "reset-mix@example.test", turnstileToken: PASSING_TOKEN },
    { ip: nextIp() },
  );
  expect(resend.status).toBe(202);
  const tokens = (await mailsTo("reset-mix@example.test"))
    .map((mail) => /token=(mk_vfy_[A-Za-z0-9_-]+)/.exec(mail.text)?.[1] ?? "")
    .filter(Boolean);
  const results = [];
  for (const token of tokens) {
    results.push(await verify(token));
  }
  const accepted = results.filter((result) => result.status === 200);
  expect(accepted).toHaveLength(1);
  expect(accepted[0]?.json).toMatchObject({ vendor: { name: "Mix Labs 2" } });
});

test("sign-up allows 5 attempts per IP each hour", async () => {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    statuses.push((await signUp(`limit-${attempt}@limits.test`, {}, "203.0.113.77")).status);
  }
  expect(statuses).toEqual([202, 202, 202, 202, 202, 429]);
});

test("unverified accounts are deleted after signup.unverifiedExpireHours and verified ones stay", async () => {
  expect((await signUp("late@example.test")).status).toBe(202);
  harness.clock.set(addHours(harness.clock.now(), 47));
  await purgeUnverifiedAccounts(harness.deps);
  expect(await userByEmail("late@example.test")).toBeDefined();
  harness.clock.set(addHours(harness.clock.now(), 2));
  expect((await purgeUnverifiedAccounts(harness.deps)).users).toBeGreaterThan(0);
  expect(await userByEmail("late@example.test")).toBeUndefined();
  expect(await userByEmail("bruno@example.test")).toBeDefined();
});

test("a link sent again near the end of the window keeps the account until that link expires", async () => {
  const hours = (await readSettings(harness.db, ["signup.unverifiedExpireHours"]))["signup.unverifiedExpireHours"];
  expect((await signUp("resent-late@example.test", { vendorName: "Resent Labs" })).status).toBe(202);
  harness.clock.set(addHours(harness.clock.now(), hours - 1));
  const resend = await api().request(
    null,
    "POST",
    "/v1/cloud/signup/resend",
    { email: "resent-late@example.test", turnstileToken: PASSING_TOKEN },
    { ip: nextIp() },
  );
  expect(resend.status).toBe(202);
  harness.clock.set(addHours(harness.clock.now(), 2));
  await purgeUnverifiedAccounts(harness.deps);
  expect(await userByEmail("resent-late@example.test")).toBeDefined();
  const verified = await verify(await lastTokenOf("resent-late@example.test"));
  expect(verified.status, verified.text).toBe(200);
  expect(verified.json).toMatchObject({ email: "resent-late@example.test", vendor: { name: "Resent Labs" } });
});

test("the sign-up takes the address in the form the password sign-in accepts", async () => {
  const unicodeLocal = await signUp("jos\u00e9@example.test");
  expect(unicodeLocal.status).toBe(400);
  expect(unicodeLocal.json).toMatchObject({ code: "invalid_request" });
  expect((await signUp("Person@B\u00fccher.example")).status).toBe(202);
  expect(await userByEmail("person@xn--bcher-kva.example")).toBeDefined();
});
