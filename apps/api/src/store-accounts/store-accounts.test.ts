import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { contacts, customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { storeCustomers, storeMagicLinks, storeSessions, storeSocialProviders } from "@marquekey/db/store-users";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type RouteClient, type TestPrincipal, type TestResponse, useHarness } from "../infra/testing.ts";
import { purgeStoreSessions } from "./store-accounts.service.ts";

const harness = useHarness("store_accounts");
const random = seededRandom("store_accounts");

let counter = 0;

type Mode = "test" | "live";

interface Shop {
  vendorId: string;
  productId: string;
  owner: TestPrincipal;
  hosts: Record<Mode, string>;
}

async function shop(vendorId = fixtureId(random, "ven_")): Promise<Shop> {
  const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null };
  const n = counter++;
  const created = await harness.request(owner, "POST", "/v1/products", { slug: `shop-${n}`, name: "Shop" });
  expect(created.status).toBe(201);
  const productId = (created.json as { id: string }).id;
  await harness.db.update(storeSettings).set({ storeEnabled: true }).where(eq(storeSettings.productId, productId));
  const hosts = { test: `test-${n}.shop.test`, live: `live-${n}.shop.test` };
  for (const mode of ["test", "live"] as const) {
    await harness.db.insert(productHosts).values({
      id: fixtureId(random, "host_"),
      vendorId,
      productId,
      mode,
      host: hosts[mode],
      source: "txt",
      verificationToken: `marquekey-verify=${n}${mode}`,
      verifiedAt: harness.clock.now(),
    });
  }
  return { vendorId, productId, owner, hosts };
}

function cookieOf(response: TestResponse, name: string): string | undefined {
  for (const line of response.headers.getSetCookie()) {
    const [pair = ""] = line.split(";");
    const at = pair.indexOf("=");
    if (pair.slice(0, at) === name) {
      return pair.slice(at + 1);
    }
  }
  return undefined;
}

function store(host: string, client: RouteClient = harness) {
  const origin = `http://${host}`;
  return (method: string, path: string, body?: unknown, cookie?: string) =>
    client.request(null, method, `${origin}${path}`, body, {
      headers: { origin, ...(cookie === undefined ? {} : { cookie }) },
    });
}

async function lastMagicLink(vendorId: string): Promise<string> {
  const [row, ...others] = await harness.db.delete(emailOutbox).where(eq(emailOutbox.vendorId, vendorId)).returning();
  if (!row || others.length > 0) {
    throw new Error("expected one email");
  }
  const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
  const token = /#token=(mk_ml_[A-Za-z0-9_-]+)/.exec(JSON.parse(payload).text)?.[1];
  if (!token) {
    throw new Error("no token in the email");
  }
  return token;
}

async function signInByEmail(s: Shop, mode: Mode, email: string) {
  const call = store(s.hosts[mode]);
  expect((await call("POST", "/v1/store/auth/magic-link", { email })).status).toBe(200);
  const verified = await call("POST", "/v1/store/auth/magic-link/verify", { token: await lastMagicLink(s.vendorId) });
  expect(verified.status).toBe(200);
  const name = mode === "test" ? "mk_store_test" : "mk_store";
  const value = cookieOf(verified, name);
  expect(value).toBeDefined();
  return { response: verified, cookie: `${name}=${value}`, value: value as string };
}

test("a magic link signs in once, sets a session cookie bound to the host and is never returned", async () => {
  const s = await shop();
  const call = store(s.hosts.test);
  const asked = await call("POST", "/v1/store/auth/magic-link", { email: "Buyer@Example.test" });
  expect(asked.status).toBe(200);
  const token = await lastMagicLink(s.vendorId);
  expect(asked.text).not.toContain(token);
  const verified = await call("POST", "/v1/store/auth/magic-link/verify", { token });
  expect(verified.status).toBe(200);
  expect(verified.json).toMatchObject({ email: "buyer@example.test", needsProfile: true, contacts: [] });
  const setCookie = verified.headers.getSetCookie().join("\n");
  expect(setCookie).toMatch(/mk_store_test=[^;]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Lax/);
  const cookie = `mk_store_test=${cookieOf(verified, "mk_store_test")}`;
  const me = await call("GET", "/v1/store/me", undefined, cookie);
  expect(me.status).toBe(200);
  expect(me.json).toMatchObject({ email: "buyer@example.test" });
  const again = await call("POST", "/v1/store/auth/magic-link/verify", { token });
  expect(again.status).toBe(401);
  expect(again.json).toMatchObject({ code: "invalid_token" });
  const out = await call("POST", "/v1/store/auth/logout", undefined, cookie);
  expect(out.status).toBe(200);
  expect((await call("GET", "/v1/store/me", undefined, cookie)).status).toBe(401);
  const [customer] = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.vendorId, s.vendorId));
  expect(customer?.emailVerifiedAt).not.toBeNull();
});

test("an expired or unknown magic link answers the same, and a cross-origin post is refused", async () => {
  const s = await shop();
  const call = store(s.hosts.test);
  await call("POST", "/v1/store/auth/magic-link", { email: "late@example.test" });
  const token = await lastMagicLink(s.vendorId);
  harness.clock.advance(16 * 60_000);
  const late = await call("POST", "/v1/store/auth/magic-link/verify", { token });
  const unknown = await call("POST", "/v1/store/auth/magic-link/verify", { token: `${token.slice(0, -2)}xx` });
  expect([late.status, late.json]).toEqual([unknown.status, unknown.json]);
  expect(late.status).toBe(401);
  const foreign = await harness.request(
    null,
    "POST",
    `http://${s.hosts.test}/v1/store/auth/magic-link`,
    { email: "late@example.test" },
    { headers: { origin: "http://evil.test" } },
  );
  expect(foreign.status).toBe(403);
  const nowhere = await store("unknown.shop.test")("POST", "/v1/store/auth/magic-link", { email: "a@example.test" });
  expect(nowhere.status).toBe(404);
});

test("a test cookie is rejected in live and a session of one vendor is rejected on the host of another", async () => {
  const a = await shop();
  const b = await shop();
  const { value } = await signInByEmail(a, "test", "cross@example.test");
  const me = (host: string, cookie: string) => store(host)("GET", "/v1/store/me", undefined, cookie);
  expect((await me(a.hosts.test, `mk_store_test=${value}`)).status).toBe(200);
  for (const cookie of [`mk_store=${value}`, `mk_store_test=${value}`]) {
    expect((await me(a.hosts.live, cookie)).status).toBe(401);
    expect((await me(b.hosts.test, cookie)).status).toBe(401);
    expect((await me(b.hosts.live, cookie)).status).toBe(401);
  }
  const live = await signInByEmail(a, "live", "cross@example.test");
  expect((await me(a.hosts.live, live.cookie)).status).toBe(200);
  expect((await me(a.hosts.test, `mk_store_test=${live.value}`)).status).toBe(401);
  const rows = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.vendorId, a.vendorId));
  expect(rows.map((row) => row.mode).sort()).toEqual(["live", "test"]);
});

test("the customer is linked to the contacts with its verified email in every customer of the vendor and mode", async () => {
  const s = await shop();
  const other = await shop();
  const email = "shared@example.test";
  const customerWith = async (owner: TestPrincipal, name: string, contactEmail: string) => {
    const made = await harness.request(owner, "POST", "/v1/customers", { name, contacts: [{ email: contactEmail }] });
    expect(made.status).toBe(201);
    return (made.json as { id: string }).id;
  };
  const first = await customerWith(s.owner, "Alpha", email);
  const second = await customerWith(s.owner, "Beta", "SHARED@example.test");
  await customerWith({ ...s.owner, mode: "live" }, "Live Co", email);
  await customerWith(other.owner, "Elsewhere", email);
  await customerWith(s.owner, "Unrelated", "someone@example.test");
  const { response, cookie } = await signInByEmail(s, "test", email);
  const account = response.json as { needsProfile: boolean; contacts: { customerId: string; customerName: string }[] };
  expect(account.needsProfile).toBe(false);
  expect(account.contacts.map((contact) => contact.customerId)).toEqual([first, second]);
  const completed = await store(s.hosts.test)(
    "PATCH",
    "/v1/store/me",
    { name: "Shared", companyName: "Gamma" },
    cookie,
  );
  expect(completed.status).toBe(200);
  expect((completed.json as { contacts: unknown[] }).contacts).toHaveLength(2);
});

test("complete your account creates the customer and its manager contact once", async () => {
  const s = await shop();
  const { cookie } = await signInByEmail(s, "test", "new@example.test");
  const call = store(s.hosts.test);
  const missing = await call("PATCH", "/v1/store/me", { name: "Ada" }, cookie);
  expect(missing.status).toBe(400);
  const done = await call("PATCH", "/v1/store/me", { name: "Ada", companyName: "Engines" }, cookie);
  expect(done.status).toBe(200);
  expect(done.json).toMatchObject({
    name: "Ada",
    needsProfile: false,
    contacts: [{ customerName: "Engines", portalRole: "manager" }],
  });
  await call("PATCH", "/v1/store/me", { name: "Ada L", companyName: "Twice" }, cookie);
  const rows = await harness.db.select().from(customers).where(eq(customers.vendorId, s.vendorId));
  expect(rows.map((row) => row.name)).toEqual(["Engines"]);
  const people = await harness.db.select().from(contacts).where(eq(contacts.vendorId, s.vendorId));
  expect(people.map((row) => [row.email, row.name, row.mode])).toEqual([["new@example.test", "Ada", "test"]]);
  expect((await call("PATCH", "/v1/store/me", { name: "X" })).status).toBe(401);
});

test("sign-in is rate limited per IP and per email with the settings", async () => {
  const s = await shop();
  await harness.db
    .insert(instanceSettings)
    .values([
      { key: "store.signInPerIpPerHour", value: 5 },
      { key: "store.magicLinkPerEmailPerHour", value: 2 },
    ])
    .onConflictDoNothing();
  try {
    const ask = (email: string, ip: string) =>
      harness.request(
        null,
        "POST",
        `http://${s.hosts.test}/v1/store/auth/magic-link`,
        { email },
        { headers: { origin: `http://${s.hosts.test}` }, ip },
      );
    for (let i = 0; i < 3; i++) {
      expect((await ask("flood@example.test", `198.51.100.${i + 1}`)).status).toBe(200);
    }
    const sent = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
    expect(sent).toHaveLength(2);
    for (let i = 0; i < 5; i++) {
      expect((await ask(`ip${i}@example.test`, "192.0.2.77")).status).toBe(200);
    }
    const limited = await ask("ip6@example.test", "192.0.2.77");
    expect(limited.status).toBe(429);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "store.signInPerIpPerHour"));
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "store.magicLinkPerEmailPerHour"));
  }
});

interface Profile {
  google: { sub: string; email: string; email_verified: boolean; name: string };
  github: { id: number; name: string; emails: { email: string; primary: boolean; verified: boolean }[] };
}

function oauthProviders(profile: Profile) {
  const issued = { code: "", challenge: "" };
  const calls: string[] = [];
  const fetch = async (input: string | URL, init?: { method?: string; headers?: HeadersInit; body?: unknown }) => {
    const url = String(input);
    calls.push(url);
    const headers = new Headers(init?.headers);
    if (url === "https://oauth2.googleapis.com/token" || url === "https://github.com/login/oauth/access_token") {
      const form = new URLSearchParams(String(init?.body));
      const verifier = form.get("code_verifier") ?? "";
      const isValid =
        form.get("code") === issued.code &&
        form.get("client_secret") === "the-secret" &&
        createHash("sha256").update(verifier).digest("base64url") === issued.challenge;
      return isValid ? Response.json({ access_token: "provider-token" }) : Response.json({}, { status: 400 });
    }
    if (headers.get("authorization") !== "Bearer provider-token") {
      return new Response("", { status: 401 });
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      return Response.json(profile.google);
    }
    if (url === "https://api.github.com/user") {
      return Response.json({ id: profile.github.id, name: profile.github.name });
    }
    if (url === "https://api.github.com/user/emails") {
      return Response.json(profile.github.emails);
    }
    return new Response("", { status: 404 });
  };
  const deps: Deps = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch } };
  return { client: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps), issued, calls };
}

async function configure(s: Shop, provider: "google" | "github") {
  const saved = await harness.request(s.owner, "PUT", `/v1/store-social-providers/${provider}`, {
    clientId: `${provider}-client`,
    clientSecret: "the-secret",
  });
  expect(saved.status).toBe(200);
}

async function socialSignIn(s: Shop, provider: "google" | "github", oauth: ReturnType<typeof oauthProviders>) {
  const call = store(s.hosts.test, oauth.client);
  const started = await call("GET", `/v1/store/auth/sign-in/${provider}`);
  expect(started.status).toBe(302);
  const location = new URL(started.headers.get("location") ?? "");
  expect(location.searchParams.get("redirect_uri")).toBe(`http://${s.hosts.test}/v1/store/auth/callback/${provider}`);
  expect(location.searchParams.get("client_id")).toBe(`${provider}-client`);
  oauth.issued.code = `code-${counter++}`;
  oauth.issued.challenge = location.searchParams.get("code_challenge") ?? "";
  const state = location.searchParams.get("state") ?? "";
  const cookie = `mk_store_oauth=${cookieOf(started, "mk_store_oauth")}`;
  const back = (query: string, withCookie = cookie) =>
    call("GET", `/v1/store/auth/callback/${provider}?${query}`, undefined, withCookie);
  return { state, cookie, back, code: oauth.issued.code };
}

test("Google signs in with the OAuth app of the vendor and PKCE, linking the account by its verified email", async () => {
  const s = await shop();
  await configure(s, "google");
  const byEmail = await signInByEmail(s, "test", "g@example.test");
  const oauth = oauthProviders({
    google: { sub: "google-sub-1", email: "G@example.test", email_verified: true, name: "Gee" },
    github: { id: 1, name: "", emails: [] },
  });
  const options = await store(s.hosts.test)("GET", "/v1/store/auth/options");
  expect(options.json).toEqual({ socialProviders: ["google"] });
  const flow = await socialSignIn(s, "google", oauth);
  const wrongState = await flow.back(`code=${flow.code}&state=other`);
  expect([wrongState.status, wrongState.headers.get("location")]).toEqual([302, "/sign-in?error=invalid_token"]);
  const noCookie = await flow.back(`code=${flow.code}&state=${flow.state}`, "");
  expect(noCookie.headers.get("location")).toBe("/sign-in?error=invalid_token");
  const done = await flow.back(`code=${flow.code}&state=${flow.state}`);
  expect([done.status, done.headers.get("location")]).toEqual([302, "/sign-in?signed-in=1"]);
  const session = cookieOf(done, "mk_store_test");
  const me = await store(s.hosts.test)("GET", "/v1/store/me", undefined, `mk_store_test=${session}`);
  expect(me.json).toMatchObject({ id: (byEmail.response.json as { id: string }).id, email: "g@example.test" });
  const [row] = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.vendorId, s.vendorId));
  expect(row?.googleSub).toBe("google-sub-1");
  expect(oauth.calls).toEqual([
    "https://oauth2.googleapis.com/token",
    "https://openidconnect.googleapis.com/v1/userinfo",
  ]);
  const unverified = oauthProviders({
    google: { sub: "google-sub-2", email: "u@example.test", email_verified: false, name: "U" },
    github: { id: 1, name: "", emails: [] },
  });
  const refused = await socialSignIn(s, "google", unverified);
  const answer = await refused.back(`code=${refused.code}&state=${refused.state}`);
  expect(answer.headers.get("location")).toBe("/sign-in?error=invalid_token");
  expect(await harness.db.select().from(storeCustomers).where(eq(storeCustomers.vendorId, s.vendorId))).toHaveLength(1);
});

test("GitHub signs in with the primary verified email and a disabled provider is not offered", async () => {
  const s = await shop();
  await configure(s, "github");
  const oauth = oauthProviders({
    google: { sub: "x", email: "x@example.test", email_verified: true, name: "X" },
    github: {
      id: 4242,
      name: "Octo",
      emails: [
        { email: "old@example.test", primary: false, verified: true },
        { email: "octo@example.test", primary: true, verified: true },
      ],
    },
  });
  const flow = await socialSignIn(s, "github", oauth);
  const done = await flow.back(`code=${flow.code}&state=${flow.state}`);
  expect(done.headers.get("location")).toBe("/sign-in?signed-in=1");
  const cookie = `mk_store_test=${cookieOf(done, "mk_store_test")}`;
  const me = await store(s.hosts.test)("GET", "/v1/store/me", undefined, cookie);
  expect(me.json).toMatchObject({ email: "octo@example.test", name: "Octo" });
  const replay = await flow.back(`code=${flow.code}&state=${flow.state}`, "");
  expect(replay.headers.get("location")).toBe("/sign-in?error=invalid_token");
  const disabled = await harness.request(s.owner, "PUT", "/v1/store-social-providers/github", {
    clientId: "github-client",
    enabled: false,
  });
  expect(disabled.status).toBe(200);
  expect((await store(s.hosts.test)("GET", "/v1/store/auth/sign-in/github")).status).toBe(404);
  expect((await store(s.hosts.test)("GET", "/v1/store/auth/sign-in/google")).status).toBe(404);
  expect((await store(s.hosts.test)("GET", "/v1/store/auth/options")).json).toEqual({ socialProviders: [] });
});

test("on a host that serves both modes the mode travels in the callback path and the session lands in test", async () => {
  const s = await shop();
  await configure(s, "google");
  const host = `both-${counter++}.shop.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId: s.vendorId,
    productId: s.productId,
    mode: null,
    host,
    source: "txt",
    verificationToken: `marquekey-verify=both${counter}`,
    verifiedAt: harness.clock.now(),
  });
  const oauth = oauthProviders({
    google: { sub: "google-both", email: "both@example.test", email_verified: true, name: "Both" },
    github: { id: 1, name: "", emails: [] },
  });
  const call = (method: string, path: string, body?: unknown, cookie?: string) =>
    oauth.client.request(null, method, `http://${host}${path}`, body, {
      headers: { origin: `http://${host}`, ...(cookie === undefined ? {} : { cookie }) },
      ip: "203.0.113.200",
    });
  const started = await call("GET", "/test/v1/store/auth/sign-in/google");
  expect(started.status).toBe(302);
  const location = new URL(started.headers.get("location") ?? "");
  expect(location.searchParams.get("redirect_uri")).toBe(`http://${host}/test/v1/store/auth/callback/google`);
  expect(started.headers.getSetCookie().join("\n")).toContain("Path=/test/v1/store/auth/callback");
  oauth.issued.code = `code-${counter++}`;
  oauth.issued.challenge = location.searchParams.get("code_challenge") ?? "";
  const query = `code=${oauth.issued.code}&state=${location.searchParams.get("state")}`;
  const cookie = `mk_store_oauth=${cookieOf(started, "mk_store_oauth")}`;
  const done = await call("GET", `/test/v1/store/auth/callback/google?${query}`, undefined, cookie);
  expect([done.status, done.headers.get("location")]).toEqual([302, "/test/sign-in?signed-in=1"]);
  const session = `mk_store_test=${cookieOf(done, "mk_store_test")}`;
  const me = await store(host)("GET", "/v1/store/me", undefined, session);
  expect(me.status).toBe(401);
  const live = await call("GET", "/v1/store/auth/sign-in/google");
  const liveUri = new URL(live.headers.get("location") ?? "").searchParams.get("redirect_uri");
  expect(liveUri).toBe(`http://${host}/v1/store/auth/callback/google`);
  const crossed = await call("GET", `/v1/store/auth/callback/google?${query}`, undefined, cookie);
  expect(crossed.headers.get("location")).toBe("/sign-in?error=invalid_token");
  const listed = await harness.request(s.owner, "GET", "/v1/store-social-providers");
  expect(listed.text).toContain(`http://${host}/test/v1/store/auth/callback/google`);
});

test("the vendor stores the OAuth secret sealed, never reads it back, and only owner and admin manage it", async () => {
  const s = await shop();
  const saved = await harness.request(s.owner, "PUT", "/v1/store-social-providers/google", {
    clientId: "client",
    clientSecret: "very-secret-value",
  });
  expect(saved.status).toBe(200);
  expect(saved.text).not.toContain("very-secret-value");
  expect(saved.json).toMatchObject({
    provider: "google",
    clientId: "client",
    isConfigured: true,
    enabled: true,
    redirectUrls: [
      `http://${s.hosts.live}/v1/store/auth/callback/google`,
      `http://${s.hosts.test}/v1/store/auth/callback/google`,
    ],
  });
  const [row] = await harness.db
    .select()
    .from(storeSocialProviders)
    .where(and(eq(storeSocialProviders.vendorId, s.vendorId), eq(storeSocialProviders.provider, "google")));
  expect(row?.clientSecretEnc).not.toContain("very-secret-value");
  const listed = await harness.request(s.owner, "GET", "/v1/store-social-providers");
  expect(listed.text).not.toContain("very-secret-value");
  const firstTime = await harness.request(s.owner, "PUT", "/v1/store-social-providers/github", { clientId: "c" });
  expect(firstTime.status).toBe(400);
  const developer = await harness.request({ ...s.owner, role: "developer" }, "GET", "/v1/store-social-providers");
  expect(developer.status).toBe(403);
  const key = await harness.request({ ...s.owner, credential: "api_key" }, "GET", "/v1/store-social-providers");
  expect(key.json).toMatchObject({ code: "panel_session_required" });
  const removed = await harness.request(s.owner, "DELETE", "/v1/store-social-providers/google");
  expect(removed.json).toMatchObject({ isConfigured: false, clientId: null });
});

test("expired sessions and used magic links are purged", async () => {
  const s = await shop();
  await signInByEmail(s, "test", "purge@example.test");
  const ofVendor = async () => ({
    sessions: (await harness.db.select().from(storeSessions).where(eq(storeSessions.vendorId, s.vendorId))).length,
    links: (await harness.db.select().from(storeMagicLinks).where(eq(storeMagicLinks.vendorId, s.vendorId))).length,
  });
  expect(await ofVendor()).toEqual({ sessions: 1, links: 1 });
  harness.clock.advance(1);
  await purgeStoreSessions(harness.deps);
  expect(await ofVendor()).toEqual({ sessions: 1, links: 0 });
  harness.clock.advance(15 * 86_400_000);
  await purgeStoreSessions(harness.deps);
  expect(await ofVendor()).toEqual({ sessions: 0, links: 0 });
});
