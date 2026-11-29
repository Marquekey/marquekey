import { afterAll, expect, test } from "bun:test";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { instanceSettings } from "@marquekey/db/settings";
import { SOCIAL_PROVIDERS, type SocialProvider, socialProviders } from "@marquekey/db/social-providers";
import { accounts, users, verifications } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { hashSecret } from "@marquekey/platform/secrets";
import { addHours } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { TestBrowser, useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { insertUnverifiedUser } from "../users/users.service.ts";
import { createSocialLab, type LabIdentity } from "./social-providers.test-lab.ts";

const harness = useHarness("social_signup");
const lab = await createSocialLab();
const realFetch = globalThis.fetch;
globalThis.fetch = lab.routeProviderHosts(realFetch);
afterAll(() => {
  globalThis.fetch = realFetch;
});

let browserCount = 0;

async function configureProviders() {
  for (const provider of SOCIAL_PROVIDERS) {
    const clientSecretEnc = await harness.deps.secrets.seal(
      harness.db,
      "instance",
      `${provider}-secret`,
      `social_providers:${provider}`,
    );
    await harness.db
      .insert(socialProviders)
      .values({ provider, clientId: `lab-${provider}`, clientSecretEnc, updatedAt: harness.clock.now() })
      .onConflictDoUpdate({
        target: socialProviders.provider,
        set: { clientSecretEnc, updatedAt: harness.clock.now() },
      });
  }
}

function person(name: string, overrides: Partial<LabIdentity> = {}): LabIdentity {
  return { email: `${name}@example.test`, name: `Person ${name}`, isEmailVerified: true, ...overrides };
}

async function socialSignIn(provider: SocialProvider, identity: LabIdentity, additionalData?: { vendorName: string }) {
  browserCount += 1;
  const browser = new TestBrowser(harness.app, `203.0.113.${browserCount}`);
  const started = await browser.request("POST", "/v1/auth/sign-in/social", {
    provider,
    callbackURL: "/dashboard/security-setup",
    errorCallbackURL: "/dashboard/login",
    additionalData,
  });
  expect(started.status).toBe(200);
  const callback = new URL(await lab.authorize((started.json as { url: string }).url, identity));
  const finished = await browser.request("GET", `${callback.pathname}${callback.search}`);
  expect(finished.status, finished.text).toBe(302);
  return { browser, location: finished.headers.get("location") ?? "" };
}

async function userByEmail(email: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.email, email));
  return user;
}

async function vendorsOf(userId: string) {
  return harness.db
    .select({ id: vendors.id, name: vendors.name, role: memberships.role })
    .from(memberships)
    .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
    .where(eq(memberships.userId, userId));
}

test("a social sign-up in cloud creates the account, its vendor on Dev and a session that only reaches test mode", async () => {
  await seedProfile(harness.deps, "cloud");
  await configureProviders();
  const identity = person("newcomer");
  const { browser, location } = await socialSignIn("github", identity, { vendorName: "Newcomer Labs" });
  expect(location).toBe("/dashboard/security-setup");
  const user = await userByEmail(identity.email);
  expect(user?.emailVerified).toBe(true);
  const owned = await vendorsOf(user?.id ?? "");
  expect(owned).toMatchObject([{ name: "Newcomer Labs", role: "owner" }]);
  const plan = await harness.db
    .select({ key: cloudPlans.key })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, owned[0]?.id ?? ""));
  expect(plan).toEqual([{ key: "dev" }]);
  const signedIn = await harness.db
    .select({ data: events.data, ip: events.ipTruncated })
    .from(events)
    .where(and(eq(events.action, "user.signed_in"), eq(events.actorId, user?.id ?? "")));
  expect(signedIn).toMatchObject([{ data: { method: "github" }, ip: expect.stringMatching(/^203\.0\.113\.0\/24$/) }]);
  const me = await browser.request("GET", "/v1/me");
  expect(me.status).toBe(200);
  expect(me.json).toMatchObject({
    session: { authMethod: "github", secondFactorAt: null, isSecondFactorDeferred: true },
    user: { emailLogin: false },
  });
  const listed = await browser.request("GET", "/v1/products", undefined, { "marquekey-mode": "test" });
  expect(listed.status).toBe(200);
  const productId = (listed.json as { data: { id: string }[] }).data[0]?.id ?? "";
  const goLive = await browser.request("POST", `/v1/products/${productId}/modes/live/activate`, undefined, {
    "marquekey-mode": "test",
  });
  expect(goLive.json).toMatchObject({ code: "second_factor_required" });
  const live = await browser.request("GET", "/v1/products", undefined, { "marquekey-mode": "live" });
  expect(live.status).toBe(403);
  expect(live.json).toMatchObject({ code: "second_factor_required" });
});

test("a deferred second factor only reaches writes of test mode: vendor-wide writes ask for it", async () => {
  const identity = person("deferred");
  const { browser } = await socialSignIn("github", identity, { vendorName: "Deferred Labs" });
  const inTest = { "marquekey-mode": "test" };
  const customer = await browser.request("POST", "/v1/customers", { name: "Globex" }, inTest);
  expect(customer.status, customer.text).toBe(201);
  const invitation = await browser.request(
    "POST",
    "/v1/invitations",
    { email: "partner@example.test", role: "admin" },
    inTest,
  );
  expect(invitation.status).toBe(403);
  expect(invitation.json).toMatchObject({ code: "second_factor_required" });
});

test("an invited member gets no deferral: without a second factor test mode asks for it too", async () => {
  const owner = await userByEmail("deferred@example.test");
  const [vendor] = await vendorsOf(owner?.id ?? "");
  const identity = person("invited");
  await harness.db.insert(users).values({
    id: "usr_invited_member",
    name: identity.name,
    email: identity.email,
    emailVerified: true,
  });
  await harness.db
    .insert(memberships)
    .values({ id: "mem_invited_member", vendorId: vendor?.id ?? "", userId: "usr_invited_member", role: "admin" });
  const { browser } = await socialSignIn("google", identity);
  const me = await browser.request("GET", "/v1/me");
  expect(me.json).toMatchObject({ session: { secondFactorAt: null, isSecondFactorDeferred: false } });
  const listed = await browser.request("GET", "/v1/products", undefined, { "marquekey-mode": "test" });
  expect(listed.status).toBe(403);
  expect(listed.json).toMatchObject({ code: "second_factor_required" });
});

test("an owner who did not create the vendor gets no deferral: invited, promoted or given the ownership", async () => {
  const founder = await userByEmail("deferred@example.test");
  const [vendor] = await vendorsOf(founder?.id ?? "");
  const vendorId = vendor?.id ?? "";
  const identity = person("second-owner");
  await harness.db.insert(users).values({
    id: "usr_second_owner",
    name: identity.name,
    email: identity.email,
    emailVerified: true,
  });
  await harness.db
    .insert(memberships)
    .values({ id: "mem_second_owner", vendorId, userId: "usr_second_owner", role: "developer" });
  const { browser } = await socialSignIn("google", identity);
  const inTest = { "marquekey-mode": "test" };
  const asDeveloper = await browser.request("GET", "/v1/products", undefined, inTest);
  expect(asDeveloper.json).toMatchObject({ code: "second_factor_required" });
  const ownerRole = and(eq(memberships.vendorId, vendorId), eq(memberships.userId, "usr_second_owner"));
  await harness.db.update(memberships).set({ role: "owner" }).where(ownerRole);
  const me = await browser.request("GET", "/v1/me");
  expect(me.json).toMatchObject({ session: { secondFactorAt: null, isSecondFactorDeferred: false } });
  const listed = await browser.request("GET", "/v1/products", undefined, inTest);
  expect(listed.status).toBe(403);
  expect(listed.json).toMatchObject({ code: "second_factor_required" });
  const founderRole = and(eq(memberships.vendorId, vendorId), eq(memberships.userId, founder?.id ?? ""));
  const [founderMembership] = await harness.db
    .select({ isVendorCreator: memberships.isVendorCreator })
    .from(memberships)
    .where(founderRole);
  expect(founderMembership).toEqual({ isVendorCreator: true });
});

test("signing in again with the same social account does not create another vendor", async () => {
  const identity = person("returning");
  await socialSignIn("google", identity);
  const user = await userByEmail(identity.email);
  expect(await vendorsOf(user?.id ?? "")).toHaveLength(1);
  await socialSignIn("google", identity);
  expect(await vendorsOf(user?.id ?? "")).toHaveLength(1);
  expect(
    await harness.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, user?.id ?? "")),
  ).toHaveLength(1);
});

test("a social login over an unverified account clears its credentials and takes it over", async () => {
  const email = "taken@example.test";
  const now = harness.clock.now();
  const userId = await harness.db.transaction(async (tx) => {
    const id =
      (await insertUnverifiedUser(tx, {
        email,
        name: "Squatter",
        passwordHash: "hash-of-the-squatter",
        locale: null,
        at: now,
      })) ?? "";
    await tx.insert(verifications).values({
      id: "vrf_pending_takeover",
      identifier: `cloud-signup:${hashSecret("mk_vfy_pending")}`,
      value: JSON.stringify({ userId: id, vendorName: "Pending Co" }),
      expiresAt: addHours(new Date(), 24),
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(sessions).values({
      id: "ses_squatter",
      userId: id,
      token: "squatter-token",
      expiresAt: addHours(now, 1),
      authMethod: "password",
      authenticatedAt: now,
      lastActiveAt: now,
    });
    return id;
  });
  const { location } = await socialSignIn("github", person("taken", { name: "Rightful Owner" }));
  expect(location).toBe("/dashboard/security-setup");
  const user = await userByEmail(email);
  expect(user).toMatchObject({ id: userId, name: "Rightful Owner", emailVerified: true, twoFactorEnabled: false });
  const credentials = await harness.db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  expect(credentials).toEqual([]);
  expect(await harness.db.select().from(sessions).where(eq(sessions.id, "ses_squatter"))).toEqual([]);
  expect(await harness.db.select().from(verifications).where(eq(verifications.id, "vrf_pending_takeover"))).toEqual([]);
  expect(await vendorsOf(userId)).toMatchObject([{ name: "Pending Co", role: "owner" }]);
  const cleared = await harness.db.select().from(events).where(eq(events.action, "user.credentials_cleared"));
  expect(cleared).toHaveLength(1);
  expect(cleared[0]?.data).toMatchObject({ reason: "social_sign_in", provider: "github" });
});

test("a provider email that is not verified is refused and creates nothing", async () => {
  const { location } = await socialSignIn("github", person("unverified", { isEmailVerified: false }));
  expect(location).toContain("error=email_not_verified");
  expect(await userByEmail("unverified@example.test")).toBeUndefined();
});

test("outside cloud a social login of an unknown email is refused and an existing user still signs in", async () => {
  await harness.db
    .update(instanceSettings)
    .set({ value: "selfhosted" })
    .where(eq(instanceSettings.key, "instance.profile"));
  const { location } = await socialSignIn("google", person("stranger"));
  expect(location).toContain("error=signup_closed");
  expect(await userByEmail("stranger@example.test")).toBeUndefined();
  const again = await socialSignIn("google", person("returning"));
  expect(again.location).toBe("/dashboard/security-setup");
});
