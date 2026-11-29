import { expect, test } from "bun:test";
import { apiKeys } from "@marquekey/db/api-keys";
import { events } from "@marquekey/db/events";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { vendors } from "@marquekey/db/vendors";
import { SCOPES } from "@marquekey/platform/scopes";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { SCOPE_PERMISSIONS } from "./api-keys.catalog.ts";

const random = seededRandom("api-keys");
const vendorId = fixtureId(random, "ven_");
const otherVendorId = fixtureId(random, "ven_");

const harness = useHarness("api_keys");

const owner = (mode: "test" | "live", extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode,
  resellerId: null,
  ...extra,
});

interface Created {
  apiKey: { id: string; mode: string; keyPrefix: string; scopes: string[]; expiresAt: string | null };
  secret: string;
}

async function createKey(principal: TestPrincipal, body: Record<string, unknown>) {
  return harness.request(principal, "POST", "/v1/api-keys", body);
}

const bearer = (secret: string, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${secret}`,
  ...extra,
});

test("every API key scope maps to a permission of the fixed roles", () => {
  expect(Object.keys(SCOPE_PERMISSIONS).sort()).toEqual(Object.keys(SCOPES).sort());
});

test("a test key starts with mk_sk_test_, is shown once and its mode comes from the key", async () => {
  const created = await createKey(owner("test"), { name: "CI", scopes: ["events:read"] });
  expect(created.status).toBe(201);
  const { apiKey, secret } = created.json as Created;
  expect(secret.startsWith("mk_sk_test_")).toBe(true);
  expect(apiKey).toMatchObject({ mode: "test", keyPrefix: secret.slice(0, 15), scopes: ["events:read"] });
  const [stored] = await harness.db.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id));
  expect(JSON.stringify(stored)).not.toContain(secret);
  const listed = await harness.request(owner("test"), "GET", "/v1/api-keys");
  expect(listed.text).not.toContain(secret);
  expect((await harness.request(owner("live"), "GET", "/v1/api-keys")).text).not.toContain(apiKey.id);
  const [event] = await harness.db.select().from(events).where(eq(events.action, "api_key.created"));
  expect(event).toMatchObject({ vendorId, mode: "test", actorType: "user" });
});

test("only a dashboard session creates keys: a CLI session or another key gets panel_session_required", async () => {
  const cli = await createKey(owner("test", { credential: "cli" }), { name: "x", scopes: ["events:read"] });
  expect(cli.status).toBe(401);
  expect(cli.json).toMatchObject({ code: "panel_session_required" });
  const key = await createKey(owner("test", { credential: "api_key" }), { name: "x", scopes: ["events:read"] });
  expect(key.status).toBe(401);
  expect(key.json).toMatchObject({ code: "panel_session_required" });
});

test("a live key needs a recent sign-in; a test key does not", async () => {
  const stale = new Date(harness.clock.now().getTime() - 10 * 60_000);
  const live = await createKey(owner("live", { authenticatedAt: stale }), { name: "prod", scopes: ["events:read"] });
  expect(live.status).toBe(403);
  expect(live.json).toMatchObject({ code: "reauth_required" });
  const test = await createKey(owner("test", { authenticatedAt: stale }), { name: "ci", scopes: ["events:read"] });
  expect(test.status).toBe(201);
  const fresh = await createKey(owner("live"), { name: "prod", scopes: ["events:read"] });
  expect((fresh.json as Created).secret.startsWith("mk_sk_live_")).toBe(true);
});

test("a key only gets scopes that the role of its creator allows in its mode", async () => {
  const developer = owner("test", { role: "developer" });
  const webhooks = await createKey(developer, { name: "dev", scopes: ["webhooks:write", "licenses:write"] });
  expect(webhooks.status).toBe(201);
  const liveDeveloper = await createKey(owner("live", { role: "developer" }), { name: "x", scopes: ["events:read"] });
  expect(liveDeveloper.status).toBe(403);
  const admin = owner("test", { role: "admin" });
  expect((await createKey(admin, { name: "a", scopes: ["products:write"] })).status).toBe(201);
});

test("product_ids of another vendor answer 404 like a product that does not exist", async () => {
  const ctx = createFixtureContext(harness.sql, { tenant: { vendorId: otherVendorId } });
  await harness.request({ vendorId: otherVendorId, mode: "test", resellerId: null }, "GET", "/v1/api-keys");
  await makeProduct(ctx);
  const foreign = await createKey(owner("test"), {
    name: "x",
    scopes: ["licenses:read"],
    productIds: [ctx.tenant.productId],
  });
  const ghost = await createKey(owner("test"), {
    name: "x",
    scopes: ["licenses:read"],
    productIds: [fixtureId(random, "prod_")],
  });
  expect(foreign.status).toBe(404);
  expect(foreign.text).toBe(ghost.text);
});

test("a key authenticates with its mode, rejects another Marquekey-Mode and never manages users or keys", async () => {
  const { secret } = (await createKey(owner("test"), { name: "ci", scopes: ["events:read"] })).json as Created;
  const listing = await harness.app.request("/v1/users", { headers: bearer(secret) });
  expect(listing.status).toBe(403);
  const mismatch = await harness.app.request("/v1/api-keys", { headers: bearer(secret, { "marquekey-mode": "live" }) });
  expect(mismatch.status).toBe(422);
  expect(await mismatch.json()).toMatchObject({ code: "mode_mismatch" });
  const me = await harness.app.request("/v1/me", { headers: bearer(secret) });
  expect(me.status).toBe(401);
});

test("a revoked key answers credential_revoked and an expired key credential_expired", async () => {
  const { apiKey, secret } = (await createKey(owner("test"), { name: "ci", scopes: ["events:read"], expiresInDays: 1 }))
    .json as Created;
  const probe = () => harness.app.request("/v1/api-keys", { headers: bearer(secret) });
  harness.clock.advance(2 * 86_400_000);
  expect(await (await probe()).json()).toMatchObject({ code: "credential_expired" });
  harness.clock.set(new Date(harness.clock.now().getTime() - 2 * 86_400_000));
  expect((await harness.request(owner("test"), "DELETE", `/v1/api-keys/${apiKey.id}`)).status).toBe(200);
  const revoked = await probe();
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).toMatchObject({ code: "credential_revoked" });
  const unknown = await harness.app.request("/v1/api-keys", { headers: bearer("mk_sk_test_nothing") });
  expect(await unknown.json()).toMatchObject({ code: "credential_invalid" });
});

test("a key never outlives the setting apiKeys.maxDays", async () => {
  const response = await createKey(owner("test"), { name: "ci", scopes: ["events:read"], expiresInDays: 400 });
  expect(response.status).toBe(400);
  expect(response.json).toMatchObject({ setting: "expiresInDays" });
});

test("the limits route tells the panel the longest expiry a key can ask for, and the key keeps the days asked", async () => {
  const limits = await harness.request(owner("test"), "GET", "/v1/api-keys/limits");
  expect(limits.status).toBe(200);
  const { maxExpiresInDays } = limits.json as { maxExpiresInDays: number };
  expect(maxExpiresInDays).toBe(365);
  const asked = await createKey(owner("test"), { name: "ci", scopes: ["events:read"], expiresInDays: 30 });
  const { apiKey } = asked.json as Created;
  const days = (Date.parse(apiKey.expiresAt ?? "") - harness.clock.now().getTime()) / 86_400_000;
  expect(Math.round(days)).toBe(30);
  const edge = await createKey(owner("test"), {
    name: "edge",
    scopes: ["events:read"],
    expiresInDays: maxExpiresInDays + 1,
  });
  expect(edge.status).toBe(400);
});

test("an empty product list is rejected instead of meaning every product", async () => {
  const response = await createKey(owner("test"), { name: "x", scopes: ["licenses:read"], productIds: [] });
  expect(response.status).toBe(400);
});

test("a key keeps reading while the vendor is deleting or moving, and a move only freezes the writes", async () => {
  const { secret } = (await createKey(owner("test"), { name: "ci", scopes: ["licenses:read", "licenses:write"] }))
    .json as Created;
  const read = () => harness.app.request("/v1/licenses", { headers: bearer(secret) });
  const write = () =>
    harness.app.request("/v1/licenses", {
      method: "POST",
      headers: bearer(secret, { "content-type": "application/json" }),
      body: JSON.stringify({}),
    });
  const setStatus = (status: "deleting" | "moving" | "active") =>
    harness.db.update(vendors).set({ status }).where(eq(vendors.id, vendorId));
  await setStatus("deleting");
  expect((await read()).status).toBe(200);
  await setStatus("moving");
  expect((await read()).status).toBe(200);
  const frozen = await write();
  expect([frozen.status, (await frozen.json()).code]).toEqual([409, "vendor_moving"]);
  await setStatus("active");
});
