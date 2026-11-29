import { beforeEach, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { type ProviderKind, paymentProviders, providerMappings } from "@marquekey/db/providers";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import { makeProviderEvent, makeProviderSubscription } from "@marquekey/db/testing/providers.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { httpProviders, ProviderApiError } from "../infra/providers.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { FakeProviders } from "../infra/testing/providers.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { installCeiling } from "../licenses/testing/licenses.fixtures.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { providerSecretAad } from "./providers.service.ts";

const harness = useHarness("providers");
let fake: FakeProviders;
let keys = 0;

beforeEach(() => {
  fake = new FakeProviders();
  harness.deps.providers = fake;
});

function newKey(label: string): string {
  keys += 1;
  return `${label}_apikey_${String(keys).padStart(4, "0")}`;
}

async function vendor(mode: "test" | "live" = "test") {
  const owner = harness.principal({ mode });
  const ctx = fixtureContextOf(harness, "providers", { vendorId: owner.vendorId, mode });
  await seedProduct(ctx);
  return { owner, ctx, productId: ctx.tenant.productId };
}

async function connect(owner: TestPrincipal, kind = "paddle", extra: Record<string, unknown> = {}) {
  const apiKey = newKey(kind);
  fake.addAccount(apiKey, { label: "Acme Inc", environment: owner.mode === "live" ? "production" : "sandbox" });
  const response = await harness.request(owner, "POST", "/v1/providers", { kind, apiKey, ...extra });
  return { ...response, apiKey, created: response.json as Record<string, unknown> & { id: string } };
}

async function rowOf(id: string) {
  const [row] = await harness.db.select().from(paymentProviders).where(eq(paymentProviders.id, id));
  if (!row) {
    throw new Error(`no provider ${id}`);
  }
  return row;
}

async function providersOf(vendorId: string) {
  return harness.db.select().from(paymentProviders).where(eq(paymentProviders.vendorId, vendorId));
}

async function actionsOf(vendorId: string) {
  const rows = await harness.db.select().from(events).where(eq(events.vendorId, vendorId));
  return rows.map((row) => row.action);
}

async function mappable(ctx: Awaited<ReturnType<typeof vendor>>["ctx"]) {
  const plan = await makePlan(ctx, { maxActivations: 5 });
  await makePlanEntitlement(ctx, { plan });
  return { plan };
}

test("a source connects with its credentials sealed, the webhook registered and the event recorded", async () => {
  const { owner } = await vendor();
  const { status, created, apiKey, text } = await connect(owner);
  expect(status).toBe(201);
  expect(created).toMatchObject({
    kind: "paddle",
    accountLabel: "Acme Inc",
    environment: "sandbox",
    status: "active",
    hasWebhookEndpoint: true,
  });
  const row = await rowOf(created.id);
  const [webhookId, webhookUrl] = [...fake.webhooks.entries()][0] ?? [];
  expect(webhookId).toBe(row.webhookEndpointId ?? "");
  expect(webhookUrl).toBe(`http://localhost/v1/providers/${row.id}/webhook`);
  const scope = { vendorId: owner.vendorId };
  expect(await harness.deps.secrets.open(harness.db, scope, row.apiKeyEnc ?? "", providerSecretAad(row, "key"))).toBe(
    apiKey,
  );
  const secret = await harness.deps.secrets.open(
    harness.db,
    scope,
    row.webhookSecretEnc ?? "",
    providerSecretAad(row, "webhook"),
  );
  expect(secret).toStartWith("whsec_fake_");
  expect(text).not.toContain(apiKey);
  expect(text).not.toContain(secret);
  expect(JSON.stringify(row)).not.toContain(apiKey);
  expect(JSON.stringify(harness.requestLogs)).not.toContain(apiKey);
  expect(await actionsOf(owner.vendorId)).toContain("provider.connected");
  const read = await harness.request(owner, "GET", `/v1/providers/${row.id}`);
  expect(read.json).toMatchObject({ id: row.id, status: "active" });
  expect(read.text).not.toContain(apiKey);
});

test("a pasted webhook secret is used as is and a provider that cannot create one asks for it", async () => {
  const { owner } = await vendor();
  const pasted = await connect(owner, "polar", { webhookSecret: "whsec_pasted" });
  expect(pasted.status).toBe(201);
  expect(pasted.created.hasWebhookEndpoint).toBe(false);
  expect(fake.webhooks.size).toBe(0);
  const apiKey = newKey("lemonsqueezy");
  fake.addAccount(apiKey, { label: "Acme", environment: "sandbox" }, { canCreateWebhooks: false });
  const missing = await harness.request(owner, "POST", "/v1/providers", { kind: "lemonsqueezy", apiKey });
  expect(missing.status).toBe(400);
  expect(await providersOf(owner.vendorId)).toHaveLength(1);
});

test("a sandbox account in live mode and a production account in test mode are provider_mode_mismatch", async () => {
  const live = await vendor("live");
  const apiKey = newKey("paddle");
  fake.addAccount(apiKey, { label: "Acme", environment: "sandbox" });
  const sandboxInLive = await harness.request(live.owner, "POST", "/v1/providers", { kind: "paddle", apiKey });
  expect([sandboxInLive.status, (sandboxInLive.json as { code: string }).code]).toEqual([
    422,
    "provider_mode_mismatch",
  ]);
  const test = await vendor("test");
  const production = newKey("paddle");
  fake.addAccount(production, { label: "Acme", environment: "production" });
  const productionInTest = await harness.request(test.owner, "POST", "/v1/providers", {
    kind: "paddle",
    apiKey: production,
  });
  expect(productionInTest.status).toBe(422);
  expect(fake.webhooks.size).toBe(0);
  expect(await providersOf(test.owner.vendorId)).toHaveLength(0);
  expect(await providersOf(live.owner.vendorId)).toHaveLength(0);
});

test("credentials the provider rejects are provider_credentials_invalid and an unreachable provider is 503", async () => {
  const { owner } = await vendor();
  const rejected = await harness.request(owner, "POST", "/v1/providers", { kind: "paddle", apiKey: "nope" });
  expect([rejected.status, (rejected.json as { code: string }).code]).toEqual([422, "provider_credentials_invalid"]);
  fake.unavailable = true;
  const down = await harness.request(owner, "POST", "/v1/providers", { kind: "paddle", apiKey: "nope" });
  expect([down.status, (down.json as { code: string }).code]).toEqual([503, "provider_unavailable"]);
  const unreachable = { ...harness.deps.outbound, fetch: () => Promise.reject(new Error("connect ECONNREFUSED")) };
  harness.deps.providers = httpProviders(unreachable);
  for (const kind of ["lemonsqueezy", "polar"]) {
    const unwired = await harness.request(owner, "POST", "/v1/providers", { kind, apiKey: "nope" });
    expect([unwired.status, (unwired.json as { code: string }).code]).toEqual([503, "provider_unavailable"]);
  }
  const withoutAdapter = httpProviders(unreachable).client("unknown" as ProviderKind, "nope");
  const failure = await withoutAdapter.readAccount().catch((error: unknown) => error);
  expect([failure instanceof ProviderApiError, (failure as ProviderApiError).status]).toEqual([true, 0]);
});

test("testing a source revokes it when the key is rejected and activates it again when it works", async () => {
  const { owner } = await vendor();
  const { created, apiKey } = await connect(owner);
  const ok = await harness.request(owner, "POST", `/v1/providers/${created.id}/test`);
  expect(ok.json).toMatchObject({ isWorking: true, provider: { status: "active" } });
  fake.accounts.delete(apiKey);
  const rejected = await harness.request(owner, "POST", `/v1/providers/${created.id}/test`);
  expect(rejected.json).toMatchObject({ isWorking: false, provider: { status: "revoked", lastError: "key_rejected" } });
  expect(await actionsOf(owner.vendorId)).toContain("provider.error");
  fake.addAccount(apiKey, { label: "Acme Inc", environment: "sandbox" });
  const back = await harness.request(owner, "POST", `/v1/providers/${created.id}/test`);
  expect(back.json).toMatchObject({ isWorking: true, provider: { status: "active", lastError: null } });
  fake.addAccount(apiKey, { label: "Acme Inc", environment: "production" });
  const changed = await harness.request(owner, "POST", `/v1/providers/${created.id}/test`);
  expect([changed.status, (changed.json as { code: string }).code]).toEqual([422, "provider_mode_mismatch"]);
});

test("a patch renames the source and a new key is verified before it replaces the old one", async () => {
  const { owner } = await vendor();
  const { created, apiKey } = await connect(owner);
  const renamed = await harness.request(owner, "PATCH", `/v1/providers/${created.id}`, { accountLabel: "Renamed" });
  expect(renamed.json).toMatchObject({ accountLabel: "Renamed" });
  const bad = await harness.request(owner, "PATCH", `/v1/providers/${created.id}`, { apiKey: "unknown" });
  expect(bad.status).toBe(422);
  const before = await rowOf(created.id);
  const fresh = newKey("paddle");
  fake.addAccount(fresh, { label: "Acme Inc", environment: "sandbox" });
  const rotated = await harness.request(owner, "PATCH", `/v1/providers/${created.id}`, { apiKey: fresh });
  expect(rotated.status).toBe(200);
  const after = await rowOf(created.id);
  expect(after.apiKeyEnc).not.toBe(before.apiKeyEnc);
  expect(
    await harness.deps.secrets.open(
      harness.db,
      { vendorId: owner.vendorId },
      after.apiKeyEnc ?? "",
      providerSecretAad(after, "key"),
    ),
  ).toBe(fresh);
  expect(apiKey).not.toBe(fresh);
});

test("every change of a source leaves an event with the fields it changed and never their values", async () => {
  const { owner } = await vendor();
  const { created } = await connect(owner);
  const updates = () =>
    harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, owner.vendorId), eq(events.action, "provider.updated")));
  const secret = "whsec_rotated_by_patch";
  expect((await harness.request(owner, "PATCH", `/v1/providers/${created.id}`, { webhookSecret: secret })).status).toBe(
    200,
  );
  expect(
    (await harness.request(owner, "PATCH", `/v1/providers/${created.id}`, { accountLabel: "Renamed" })).status,
  ).toBe(200);
  const rows = await updates();
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.data)).toContainEqual({
    providerId: created.id,
    kind: "paddle",
    changes: ["webhookSecret"],
  });
  expect(rows.map((row) => row.data)).toContainEqual({
    providerId: created.id,
    kind: "paddle",
    changes: ["accountLabel"],
  });
  expect(JSON.stringify(rows)).not.toContain(secret);
});

test("disconnecting deletes the registered webhook, drops the secrets and keeps the row as deleted", async () => {
  const { owner } = await vendor();
  const { created } = await connect(owner);
  const response = await harness.request(owner, "DELETE", `/v1/providers/${created.id}`);
  expect(response.status).toBe(200);
  expect(response.json).toMatchObject({ status: "deleted", hasWebhookEndpoint: false });
  const row = await rowOf(created.id);
  expect([row.status, row.apiKeyEnc, row.webhookSecretEnc, row.webhookEndpointId]).toEqual([
    "deleted",
    null,
    null,
    null,
  ]);
  expect(fake.webhooks.size).toBe(0);
  expect(await actionsOf(owner.vendorId)).toContain("provider.disconnected");
  expect((await harness.request(owner, "DELETE", `/v1/providers/${created.id}`)).status).toBe(404);
  const listed = await harness.request(owner, "GET", "/v1/providers");
  expect((listed.json as { data: { status: string }[] }).data.map((item) => item.status)).toEqual(["deleted"]);
});

test("disconnecting with live subscriptions is provider_in_use and force needs the label typed", async () => {
  const { owner, ctx } = await vendor();
  const { created } = await connect(owner);
  const provider = await rowOf(created.id);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const subscription = await makeProviderSubscription(ctx, { provider, license });
  const blocked = await harness.request(owner, "DELETE", `/v1/providers/${created.id}`);
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "provider_in_use", subscriptions: [{ id: subscription.id }] });
  const unconfirmed = await harness.request(owner, "DELETE", `/v1/providers/${created.id}?force=true`);
  expect(unconfirmed.status).toBe(400);
  const forced = await harness.request(
    owner,
    "DELETE",
    `/v1/providers/${created.id}?force=true&confirm=${encodeURIComponent("Acme Inc")}`,
  );
  expect(forced.status).toBe(200);
  expect(forced.json).toMatchObject({ status: "deleted" });
});

test("a mapping validates plan, catalog limits, support level, interval and the certificate ceiling", async () => {
  const { owner, ctx, productId } = await vendor();
  const { created } = await connect(owner);
  const { plan } = await mappable(ctx);
  const base = { productId, externalRef: "pri_1", planId: plan.id };
  const path = `/v1/providers/${created.id}/mappings`;
  const ok = await harness.request(owner, "POST", path, {
    ...base,
    instances: 2,
    interval: "P1Y",
    checkoutUrl: "https://pay.example/buy",
  });
  expect(ok.status).toBe(201);
  expect(ok.json).toMatchObject({
    externalRef: "pri_1",
    planId: plan.id,
    instances: 2,
    interval: "P1Y",
    enabled: true,
  });
  const duplicate = await harness.request(owner, "POST", path, { ...base, instances: 3 });
  expect([duplicate.status, (duplicate.json as { code: string }).code]).toEqual([409, "mapping_ref_in_use"]);
  const insecure = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_2",
    checkoutUrl: "http://pay.example",
  });
  expect(insecure.status).toBe(400);
  const perpetualWithInterval = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_3",
    perpetual: true,
    interval: "P1Y",
  });
  expect(perpetualWithInterval.status).toBe(400);
  const unknownLimit = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_4",
    addons: { limit: { "no.such": 1 } },
  });
  expect([unknownLimit.status, (unknownLimit.json as { code: string }).code]).toEqual([422, "invalid_terms"]);
  const unknownSupport = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_5",
    supportLevelKey: "gold-plus",
  });
  expect(unknownSupport.status).toBe(400);
  const strangerPlan = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_6",
    planId: "plan_missing",
  });
  expect(strangerPlan.status).toBe(404);
  const archived = await makePlan(ctx, { archivedAt: new Date("2026-01-01T00:00:00Z") });
  const archivedPlan = await harness.request(owner, "POST", path, {
    ...base,
    externalRef: "pri_7",
    planId: archived.id,
  });
  expect(archivedPlan.status).toBe(400);
  expect(await actionsOf(owner.vendorId)).toContain("provider_mapping.created");
  const [stored] = await harness.db.select().from(providerMappings);
  expect(stored?.vendorId).toBe(owner.vendorId);
});

test("a mapping above the ceiling of the issuer certificate is rejected when saved", async () => {
  const setup = await withRoot(harness);
  const { owner } = setup;
  const ctx = fixtureContextOf(harness, "providers", { ...setup.scope });
  await installCeiling(harness, setup, { features: ["*"], limits: {}, mdl: 86_400 * 400 });
  const { created } = await connect(owner);
  const { plan } = await mappable(ctx);
  const path = `/v1/providers/${created.id}/mappings`;
  const base = { productId: setup.scope.productId, externalRef: "pri_big", planId: plan.id };
  const response = await harness.request(owner, "POST", path, { ...base, instances: 11 });
  expect([response.status, (response.json as { code: string }).code]).toEqual([422, "exceeds_issuer_certificate"]);
  const within = await harness.request(owner, "POST", path, { ...base, instances: 10 });
  expect(within.status).toBe(201);
});

test("mappings list, patch and delete inside their provider and in their own mode", async () => {
  const { owner, ctx, productId } = await vendor();
  const { created } = await connect(owner);
  const { plan } = await mappable(ctx);
  const path = `/v1/providers/${created.id}/mappings`;
  const first = (await harness.request(owner, "POST", path, { productId, externalRef: "pri_a", planId: plan.id }))
    .json as { id: string };
  await harness.request(owner, "POST", path, { productId, externalRef: "pri_b", planId: plan.id });
  const listed = await harness.request(owner, "GET", `${path}?productId=${productId}`);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  const patched = await harness.request(owner, "PATCH", `${path}/${first.id}`, { enabled: false, instances: 4 });
  expect(patched.json).toMatchObject({ enabled: false, instances: 4 });
  const removed = await harness.request(owner, "DELETE", `${path}/${first.id}`);
  expect(removed.status).toBe(200);
  expect((await harness.request(owner, "DELETE", `${path}/${first.id}`)).status).toBe(404);
  const other = await harness.request(owner, "GET", path);
  expect((other.json as { data: unknown[] }).data).toHaveLength(1);
  expect((await harness.request({ ...owner, mode: "live" }, "GET", path)).status).toBe(404);
});

test("Stripe and an external source do not live together: 409 both ways", async () => {
  const { owner, ctx, productId } = await vendor();
  const { created } = await connect(owner);
  const { plan } = await mappable(ctx);
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: true })
    .where(and(eq(storeSettings.vendorId, owner.vendorId), eq(storeSettings.productId, productId)));
  const path = `/v1/providers/${created.id}/mappings`;
  const blocked = await harness.request(owner, "POST", path, { productId, externalRef: "pri_s", planId: plan.id });
  expect([blocked.status, (blocked.json as { code: string }).code]).toEqual([409, "stripe_checkout_active"]);
  const disabled = await harness.request(owner, "POST", path, {
    productId,
    externalRef: "pri_s",
    planId: plan.id,
    enabled: false,
  });
  expect(disabled.status).toBe(201);
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: false })
    .where(and(eq(storeSettings.vendorId, owner.vendorId), eq(storeSettings.productId, productId)));
  const active = await harness.request(owner, "POST", path, { productId, externalRef: "pri_t", planId: plan.id });
  expect(active.status).toBe(201);
  const turnOn = await harness.request(owner, "PATCH", `/v1/store-settings/${productId}`, { checkoutEnabled: true });
  expect([turnOn.status, (turnOn.json as { code: string }).code]).toEqual([409, "provider_checkout_active"]);
});

test("the catalog of the provider is read through the adapter", async () => {
  const { owner } = await vendor();
  const { created, apiKey } = await connect(owner);
  const item = { ref: "pri_1", name: "Pro yearly", interval: "P1Y", amount: 9900, currency: "usd" };
  fake.addAccount(apiKey, { label: "Acme Inc", environment: "sandbox" }, { catalog: [item as never] });
  const response = await harness.request(owner, "GET", `/v1/providers/${created.id}/catalog`);
  expect(response.json).toEqual({ entries: [item] });
});

test("without the license of the capability the writes answer 403 and the reads keep working", async () => {
  const { owner } = await vendor();
  const { created } = await connect(owner);
  const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
    ...harness.apiDeps,
    marquekeyPublicKeys: ["unused"],
  });
  const write = await locked.request(owner, "POST", "/v1/providers", { kind: "paddle", apiKey: "x" });
  expect([write.status, (write.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
  const patch = await locked.request(owner, "PATCH", `/v1/providers/${created.id}`, { accountLabel: "x" });
  expect(patch.status).toBe(403);
  const read = await locked.request(owner, "GET", "/v1/providers");
  expect(read.status).toBe(200);
});

test("only the owner manages connections and a plain role cannot", async () => {
  const { owner } = await vendor();
  const admin = { ...owner, role: "admin" as const };
  const denied = await harness.request(admin, "POST", "/v1/providers", { kind: "paddle", apiKey: "x" });
  expect(denied.status).toBe(403);
  const read = await harness.request(admin, "GET", "/v1/providers");
  expect(read.status).toBe(200);
});

test("a source of another vendor is not found and nothing of it leaks", async () => {
  const mine = await vendor();
  const theirs = await vendor();
  const { created } = await connect(theirs.owner);
  for (const [method, path] of [
    ["GET", `/v1/providers/${created.id}`],
    ["GET", `/v1/providers/${created.id}/mappings`],
    ["GET", `/v1/providers/${created.id}/events`],
    ["GET", `/v1/providers/${created.id}/catalog`],
    ["POST", `/v1/providers/${created.id}/test`],
    ["DELETE", `/v1/providers/${created.id}`],
  ] as const) {
    expect([method, path, (await harness.request(mine.owner, method, path)).status]).toEqual([method, path, 404]);
  }
  expect((await harness.request(mine.owner, "GET", "/v1/providers")).json).toMatchObject({ data: [] });
});

test("a reseller credential never reaches the payment sources of the vendor", async () => {
  const { owner } = await vendor();
  const { created } = await connect(owner);
  const reseller = { ...owner, resellerId: "res_01J00000000000000000000000", credential: "api_key" as const };
  for (const path of ["/v1/providers", `/v1/providers/${created.id}`, `/v1/providers/${created.id}/mappings`]) {
    expect([path, (await harness.request(reseller, "GET", path)).status]).toEqual([path, 403]);
  }
});

test("the events of a source list newest first, filter by result and never show another source", async () => {
  const { owner, ctx } = await vendor();
  const { created } = await connect(owner);
  const other = (await connect(owner)).created;
  const provider = await rowOf(created.id);
  const first = await makeProviderEvent(ctx, {
    provider,
    result: "applied",
    receivedAt: new Date("2026-01-01T00:00:00Z"),
  });
  const second = await makeProviderEvent(ctx, {
    provider,
    result: "unmapped",
    receivedAt: new Date("2026-01-02T00:00:00Z"),
  });
  await makeProviderEvent(ctx, { provider: await rowOf(other.id) });
  const listed = await harness.request(owner, "GET", `/v1/providers/${created.id}/events`);
  expect((listed.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([second.id, first.id]);
  const filtered = await harness.request(owner, "GET", `/v1/providers/${created.id}/events?result=unmapped`);
  expect((filtered.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([second.id]);
});
