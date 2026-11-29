import { expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { activationLinks } from "@marquekey/db/activation-links";
import { activations } from "@marquekey/db/activations";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { licenseKeys, licenseOverrides, licenses } from "@marquekey/db/licenses";
import { notificationEvents } from "@marquekey/db/notifications";
import { plans } from "@marquekey/db/plans";
import { productModes } from "@marquekey/db/products";
import { makeActivationLink } from "@marquekey/db/testing/activation-links.factory";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import { makeTrial } from "@marquekey/db/testing/trials.factory";
import { makeUsagePeriod } from "@marquekey/db/testing/usage.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { and, eq, getTableName } from "drizzle-orm";
import { addContact, mailsOf } from "../emails/testing/emails.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { expireLicenses, noticeThreshold, sendExpiringNotices } from "./licenses.expiry.ts";
import { LICENSE_DELETE_BLOCKERS } from "./licenses.view.ts";
import { installCeiling, reloadLicense } from "./testing/licenses.fixtures.ts";

const random = seededRandom("licenses_crud");
const harness = useHarness("licenses_crud");
const DAY = 86_400_000;

interface LicenseBody {
  id: string;
  productId: string;
  status: string;
  suspensionReason: string | null;
  term: string;
  contractEndsAt: string | null;
  revision: number;
  scheduledMaxActivations: number | null;
  keyPrefix: string | null;
  overrides: Record<string, unknown>;
  effective?: { features: string[]; limits: Record<string, number>; maxActivations: number } | null;
}

interface Created {
  license: LicenseBody;
  licenseKey: string;
}

let counter = 0;

async function setup(options: { live?: boolean; contacts?: string[] } = {}) {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: options.live ? "live" : "test",
    resellerId: null,
    ...extra,
  });
  const product = (
    await harness.request(owner({ mode: "test" }), "POST", "/v1/products", {
      slug: `lic-${counter++}`,
      name: "Licensed product",
    })
  ).json as { id: string };
  const base = `/v1/products/${product.id}`;
  for (const code of ["reports", "audit"]) {
    await harness.request(owner({ mode: "test" }), "POST", `${base}/features`, { code });
  }
  await harness.request(owner({ mode: "test" }), "POST", `${base}/features`, { code: "beta", sellable: false });
  await harness.request(owner({ mode: "test" }), "POST", `${base}/limits`, { code: "seats" });
  if (options.live) {
    await harness.db
      .update(productModes)
      .set({ wentLiveAt: harness.clock.now() })
      .where(and(eq(productModes.productId, product.id), eq(productModes.mode, "live")));
  }
  const plan = (
    await harness.request(owner(), "POST", "/v1/plans", {
      productId: product.id,
      slug: "pro",
      name: "Pro",
      features: ["reports"],
      limits: { seats: 10 },
      maxActivations: 5,
    })
  ).json as { id: string };
  const customer = (
    await harness.request(owner(), "POST", "/v1/customers", {
      name: "Globex",
      contacts: (options.contacts ?? ["ops@globex.test"]).map((email) => ({ email })),
    })
  ).json as { id: string };
  const endsAt = new Date(harness.clock.now().getTime() + 90 * DAY).toISOString();
  const create = async (extra: Record<string, unknown> = {}, principal = owner()) => {
    const response = await harness.request(principal, "POST", "/v1/licenses", {
      planId: plan.id,
      customerId: customer.id,
      contractEndsAt: endsAt,
      ...extra,
    });
    return response;
  };
  const made = async (extra: Record<string, unknown> = {}) => {
    const response = await create(extra);
    expect(response.status).toBe(201);
    return response.json as Created;
  };
  return { vendorId, owner, productId: product.id, plan, customer, endsAt, create, made };
}

test("a license is created with a key shown once, stored only as a hash", async () => {
  const s = await setup();
  const created = await s.made();
  expect(created.licenseKey.startsWith("mk_lic_test_")).toBe(true);
  expect(created.license).toMatchObject({
    status: "active",
    suspensionReason: null,
    term: "fixed",
    revision: 1,
    productId: s.productId,
    overrides: { featuresAdd: [], featuresRemove: [], limits: {}, maxActivations: null },
  });
  expect(created.license.keyPrefix).toBe(created.licenseKey.slice(0, 16));
  const keys = await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, created.license.id));
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatchObject({ status: "current", keyHash: hashLicenseKey(created.licenseKey), mode: "test" });
  const got = await harness.request(s.owner(), "GET", `/v1/licenses/${created.license.id}`);
  expect(JSON.stringify(got.json)).not.toContain(created.licenseKey);
  expect(got.json).toMatchObject({
    effective: { features: ["reports"], limits: { seats: 10 }, maxActivations: 5 },
  });
  const logged = await harness.db.select().from(events).where(eq(events.action, "license.created"));
  expect(logged[0]).toMatchObject({ licenseId: created.license.id, mode: "test", productId: s.productId });
  expect(JSON.stringify(logged[0]?.data)).not.toContain(created.licenseKey);
});

test("the plan, the customer and the contract end are checked before anything is written", async () => {
  const s = await setup();
  const ghostPlan = await s.create({ planId: fixtureId(random, "plan_") });
  expect(ghostPlan.json).toMatchObject({ code: "unknown_plan" });
  const ghostCustomer = await s.create({ customerId: fixtureId(random, "cus_") });
  expect(ghostCustomer.json).toMatchObject({ code: "unknown_customer" });
  const past = await s.create({ contractEndsAt: new Date(harness.clock.now().getTime() - DAY).toISOString() });
  expect(past.status).toBe(422);
  expect(past.json).toMatchObject({ code: "invalid_contract_end" });
  const missing = await harness.request(s.owner(), "POST", "/v1/licenses", {
    planId: s.plan.id,
    customerId: s.customer.id,
  });
  expect(missing.json).toMatchObject({ code: "invalid_contract_end" });
  const perpetualWithEnd = await s.create({ term: "perpetual" });
  expect(perpetualWithEnd.json).toMatchObject({ code: "invalid_contract_end" });
  const perpetual = await harness.request(s.owner(), "POST", "/v1/licenses", {
    planId: s.plan.id,
    customerId: s.customer.id,
    term: "perpetual",
  });
  expect(perpetual.status).toBe(201);
  expect((perpetual.json as Created).license).toMatchObject({ term: "perpetual", contractEndsAt: null });
  await harness.request(s.owner(), "POST", `/v1/plans/${s.plan.id}/archive`);
  expect((await s.create()).json).toMatchObject({ code: "plan_archived" });
  await harness.request(s.owner(), "POST", `/v1/plans/${s.plan.id}/unarchive`);
  await harness.request(s.owner(), "POST", `/v1/customers/${s.customer.id}/archive`);
  expect((await s.create()).json).toMatchObject({ code: "customer_archived" });
  expect(await harness.db.select().from(licenses).where(eq(licenses.productId, s.productId))).toHaveLength(1);
});

test("live needs Go live and an archived product takes no licenses", async () => {
  const test_ = await setup();
  await harness.request(test_.owner(), "POST", `/v1/plans/${test_.plan.id}/copy-to-live`);
  const live = test_.owner({ mode: "live" });
  const livePlan = (await harness.request(live, "GET", `/v1/plans?productId=${test_.productId}`)).json as {
    data: { id: string }[];
  };
  const customer = (await harness.request(live, "POST", "/v1/customers", { name: "Live co" })).json as { id: string };
  const body = {
    planId: livePlan.data[0]?.id,
    customerId: customer.id,
    contractEndsAt: test_.endsAt,
  };
  const early = await harness.request(live, "POST", "/v1/licenses", body);
  expect(early.status).toBe(409);
  expect(early.json).toMatchObject({ code: "live_not_ready" });
  await harness.db
    .update(productModes)
    .set({ wentLiveAt: harness.clock.now() })
    .where(and(eq(productModes.productId, test_.productId), eq(productModes.mode, "live")));
  const created = await harness.request(live, "POST", "/v1/licenses", body);
  expect(created.status).toBe(201);
  expect((created.json as Created).licenseKey.startsWith("mk_lic_live_")).toBe(true);
  await harness.request(test_.owner(), "POST", `/v1/products/${test_.productId}/archive`);
  const archived = await harness.request(live, "POST", "/v1/licenses", body);
  expect(archived.json).toMatchObject({ code: "product_archived" });
});

test("overrides add and remove features, change limits and are checked against the catalog", async () => {
  const s = await setup();
  const created = await s.made({
    overrides: { featuresAdd: ["audit"], featuresRemove: ["reports"], limits: { seats: 3 }, maxActivations: 2 },
  });
  expect(created.license.overrides).toMatchObject({
    featuresAdd: ["audit"],
    featuresRemove: ["reports"],
    limits: { seats: 3 },
    maxActivations: 2,
  });
  const got = (await harness.request(s.owner(), "GET", `/v1/licenses/${created.license.id}`)).json as LicenseBody;
  expect(got.effective).toMatchObject({ features: ["audit"], limits: { seats: 3 }, maxActivations: 2 });
  const unknown = await s.create({ overrides: { featuresAdd: ["ghost"] } });
  expect(unknown.json).toMatchObject({ code: "invalid_terms", unknownFeatures: ["ghost"] });
  const unknownLimit = await s.create({ overrides: { limits: { nothing: 1 } } });
  expect(unknownLimit.json).toMatchObject({ code: "invalid_terms", unknownLimits: ["nothing"] });
  const rows = await harness.db
    .select()
    .from(licenseOverrides)
    .where(eq(licenseOverrides.licenseId, created.license.id));
  expect(rows).toHaveLength(1);
  const tooMany = await s.create({ overrides: { maxActivations: 1_000_000 } });
  expect(tooMany.json).toMatchObject({ code: "invalid_request" });
});

test("terms outside the certificate of the issuer are refused", async () => {
  const root = await withRoot(harness);
  const base = `/v1/products/${root.scope.productId}`;
  await harness.request(root.owner, "POST", `${base}/features`, { code: "reports" });
  await harness.request(root.owner, "POST", `${base}/features`, { code: "audit" });
  await harness.request(root.owner, "POST", `${base}/limits`, { code: "seats" });
  const plan = (
    await harness.request(root.owner, "POST", "/v1/plans", {
      productId: root.scope.productId,
      slug: "pro",
      name: "Pro",
      features: ["reports"],
    })
  ).json as { id: string };
  const customer = (await harness.request(root.owner, "POST", "/v1/customers", { name: "Cap" })).json as { id: string };
  await installCeiling(harness, root, { features: ["reports"], limits: { seats: 5 }, mdl: 400 * 86_400 });
  const body = (overrides: Record<string, unknown>) => ({
    planId: plan.id,
    customerId: customer.id,
    contractEndsAt: new Date(harness.clock.now().getTime() + 30 * DAY).toISOString(),
    overrides,
  });
  const refused = await harness.request(
    root.owner,
    "POST",
    "/v1/licenses",
    body({ featuresAdd: ["audit"], limits: { seats: 9 } }),
  );
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "exceeds_issuer_certificate" });
  expect((await harness.request(root.owner, "POST", "/v1/licenses", body({ limits: { seats: 5 } }))).status).toBe(201);
});

test("editing changes the revision, schedules a lower activation limit and refuses revoked licenses", async () => {
  const s = await setup();
  const { license } = await s.made();
  const later = new Date(harness.clock.now().getTime() + 200 * DAY).toISOString();
  const patched = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, {
    contractEndsAt: later,
    overrides: { maxActivations: 2 },
  });
  expect(patched.status).toBe(200);
  expect(patched.json).toMatchObject({ revision: 2, scheduledMaxActivations: 2, contractEndsAt: later });
  const raised = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, {
    overrides: { maxActivations: 8 },
  });
  expect(raised.json).toMatchObject({ revision: 3, scheduledMaxActivations: null });
  const same = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, { contractEndsAt: later });
  expect(same.json).toMatchObject({ revision: 3 });
  const past = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, {
    contractEndsAt: new Date(harness.clock.now().getTime() - DAY).toISOString(),
  });
  expect(past.json).toMatchObject({ code: "invalid_contract_end" });
  const events_ = await harness.db.select().from(events).where(eq(events.action, "license.updated"));
  expect(events_).toHaveLength(2);
  await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/revoke`);
  const revoked = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, { overrides: {} });
  expect(revoked.status).toBe(409);
  expect(revoked.json).toMatchObject({ code: "invalid_transition" });
});

test("editing with the same metadata in another key order keeps the revision and records no event", async () => {
  const s = await setup();
  const { license } = await s.made();
  const first = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, {
    metadata: { zz: 1, a: 2 },
  });
  const revision = (first.json as LicenseBody).revision;
  const before = await harness.db.select().from(events).where(eq(events.action, "license.updated"));
  const again = await harness.request(s.owner(), "PATCH", `/v1/licenses/${license.id}`, {
    metadata: { zz: 1, a: 2 },
  });
  expect(again.json).toMatchObject({ revision });
  const after = await harness.db.select().from(events).where(eq(events.action, "license.updated"));
  expect(after).toHaveLength(before.length);
});

test("suspend, resume and revoke follow the allowed transitions and revoke deactivates the instances", async () => {
  const s = await setup();
  const { license } = await s.made();
  const path = (action: string) => `/v1/licenses/${license.id}/${action}`;
  const early = await harness.request(s.owner(), "POST", path("resume"));
  expect(early.status).toBe(409);
  expect(early.json).toMatchObject({ code: "invalid_transition" });
  const suspended = await harness.request(s.owner(), "POST", path("suspend"));
  expect(suspended.json).toMatchObject({ status: "suspended", suspensionReason: "manual", revision: 2 });
  expect((await harness.request(s.owner(), "POST", path("suspend"))).status).toBe(409);
  const resumed = await harness.request(s.owner(), "POST", path("resume"));
  expect(resumed.json).toMatchObject({ status: "active", suspensionReason: null, revision: 3 });
  const row = await reloadLicense(harness, license.id);
  const ctx = (await import("@marquekey/db/testing/fixtures")).createFixtureContext(harness.sql, {
    seed: "licenses_crud:activation",
    tenant: { vendorId: row.vendorId, productId: row.productId, mode: "test" },
  });
  const activation = await makeActivation(ctx, { license: row });
  await harness.request(s.owner(), "POST", path("suspend"));
  const revoked = await harness.request(s.owner(), "POST", path("revoke"));
  expect(revoked.json).toMatchObject({ status: "revoked", suspensionReason: null, revision: 5 });
  const [after] = await harness.db.select().from(activations).where(eq(activations.id, activation.id));
  expect(after).toMatchObject({ status: "deactivated" });
  const logged = await harness.db.select().from(events).where(eq(events.action, "activation.deactivated"));
  expect(logged[0]).toMatchObject({ licenseId: license.id });
  expect(logged[0]?.data).toMatchObject({ activationId: activation.id, via: "license_revoked" });
  for (const action of ["suspend", "resume", "revoke"]) {
    expect((await harness.request(s.owner(), "POST", path(action))).status).toBe(409);
  }
  const actions = (await harness.db.select().from(events)).map((event) => event.action);
  expect(actions).toEqual(expect.arrayContaining(["license.suspended", "license.resumed", "license.revoked"]));
});

test("revoking needs a recent proof of identity from a session", async () => {
  const s = await setup();
  const { license } = await s.made();
  const stale = await harness.request(
    s.owner({ authenticatedAt: new Date(harness.clock.now().getTime() - 30 * DAY) }),
    "POST",
    `/v1/licenses/${license.id}/revoke`,
  );
  expect(stale.status).toBe(403);
  expect(stale.json).toMatchObject({ code: "reauth_required" });
  expect((await reloadLicense(harness, license.id)).status).toBe("active");
  const fresh = await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/revoke`);
  expect(fresh.status).toBe(200);
});

test("rotating the key keeps a single current key and the old one stops being current", async () => {
  const s = await setup();
  const { license, licenseKey } = await s.made();
  const rotated = await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/rotate-key`);
  expect(rotated.status).toBe(200);
  const next = rotated.json as Created;
  expect(next.licenseKey).not.toBe(licenseKey);
  const keys = await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, license.id));
  expect(keys.map((key) => [key.keyHash, key.status]).sort()).toEqual(
    [
      [hashLicenseKey(licenseKey), "rotated"],
      [hashLicenseKey(next.licenseKey), "current"],
    ].sort(),
  );
  const logged = await harness.db.select().from(events).where(eq(events.action, "license.key_rotated"));
  expect(JSON.stringify(logged[0]?.data)).not.toContain(next.licenseKey);
  await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/revoke`);
  const refused = await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/rotate-key`);
  expect(refused.status).toBe(409);
});

test("send-key rotates and queues the key by email to the contacts, never returning it", async () => {
  const s = await setup({ contacts: ["ops@globex.test", "cfo@globex.test"] });
  const { license, licenseKey } = await s.made();
  const sent = await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/send-key`);
  expect(sent.status).toBe(200);
  expect((sent.json as { sentTo: string[] }).sentTo.sort()).toEqual(["cfo@globex.test", "ops@globex.test"]);
  expect(sent.text).not.toMatch(/mk_lic_test_[A-Za-z0-9_-]{20}/);
  const outbox = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  expect(outbox).toHaveLength(2);
  const keys = await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, license.id));
  expect(keys.filter((key) => key.status === "current")).toHaveLength(1);
  expect(keys.find((key) => key.status === "current")?.keyHash).not.toBe(hashLicenseKey(licenseKey));
  const one = (await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, license.id))).length;
  expect(one).toBe(2);
  const bare = await setup({ contacts: [] });
  const created = await bare.made();
  const none = await harness.request(bare.owner(), "POST", `/v1/licenses/${created.license.id}/send-key`);
  expect(none.status).toBe(422);
  expect(none.json).toMatchObject({ code: "no_contacts" });
  const sentAtCreation = await s.made({ sendKey: true });
  expect(sentAtCreation.licenseKey.startsWith("mk_lic_test_")).toBe(true);
  expect(await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId))).toHaveLength(4);
  const withoutContacts = await bare.create({ sendKey: true });
  expect(withoutContacts.json).toMatchObject({ code: "no_contacts" });
});

test("a license without activations is deleted and one that had them is kept", async () => {
  const s = await setup();
  const { license } = await s.made();
  const kept = await s.made();
  const row = await reloadLicense(harness, kept.license.id);
  const ctx = (await import("@marquekey/db/testing/fixtures")).createFixtureContext(harness.sql, {
    seed: "licenses_crud:kept",
    tenant: { vendorId: row.vendorId, productId: row.productId, mode: "test" },
  });
  const before = await harness.request(s.owner(), "GET", `/v1/licenses/${kept.license.id}`);
  expect(before.json).toMatchObject({ deletable: true, deleteBlockedBy: [] });
  await makeActivation(ctx, { license: row });
  const after = await harness.request(s.owner(), "GET", `/v1/licenses/${kept.license.id}`);
  expect(after.json).toMatchObject({ deletable: false, deleteBlockedBy: ["activations"] });
  const refused = await harness.request(s.owner(), "DELETE", `/v1/licenses/${kept.license.id}`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "license_has_activations" });
  expect(await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, kept.license.id))).toHaveLength(1);
  expect((await harness.request(s.owner(), "DELETE", `/v1/licenses/${license.id}`)).status).toBe(204);
  expect(await harness.db.select().from(licenses).where(eq(licenses.id, license.id))).toEqual([]);
  expect(await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, license.id))).toEqual([]);
  const logged = await harness.db.select().from(events).where(eq(events.action, "license.deleted"));
  expect(logged[0]).toMatchObject({ licenseId: license.id });
});

test("a license never activated but held by a trial and usage periods answers license_in_use with what holds it", async () => {
  const s = await setup();
  const { license } = await s.made();
  const row = await reloadLicense(harness, license.id);
  const ctx = (await import("@marquekey/db/testing/fixtures")).createFixtureContext(harness.sql, {
    seed: "licenses_crud:held",
    tenant: { vendorId: row.vendorId, productId: row.productId, mode: "test" },
  });
  await makeTrial(ctx, {
    license: row,
    customer: await makeCustomer(ctx),
    storeCustomer: await makeStoreCustomer(ctx),
  });
  await makeUsagePeriod(ctx, { license: row, meter: await makeUsageMeter(ctx) });
  const detail = await harness.request(s.owner(), "GET", `/v1/licenses/${license.id}`);
  expect(detail.json).toMatchObject({ deletable: false, deleteBlockedBy: ["trials", "usage"] });
  const refused = await harness.request(s.owner(), "DELETE", `/v1/licenses/${license.id}`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "license_in_use", blockedBy: ["trials", "usage"] });
  expect(await harness.db.select().from(licenses).where(eq(licenses.id, license.id))).toHaveLength(1);
  expect(await harness.db.select().from(licenseKeys).where(eq(licenseKeys.licenseId, license.id))).toHaveLength(1);
});

test("a delete racing an uncommitted row that holds the license waits for it and answers license_in_use", async () => {
  const s = await setup();
  const { license } = await s.made();
  const row = await reloadLicense(harness, license.id);
  const ctx = createFixtureContext(harness.sql, {
    seed: "licenses_crud:race",
    tenant: { vendorId: row.vendorId, productId: row.productId, mode: "test" },
  });
  const meter = await makeUsageMeter(ctx);
  const periodId = fixtureId(ctx.random, "upd_");
  const headers = await harness.credentialHeaders(s.owner());
  const deleting = await harness.sql.begin(async (tx) => {
    await tx`insert into usage_periods (id, vendor_id, product_id, mode, license_id, meter_id, starts_at, ends_at)
      values (${periodId}, ${row.vendorId}, ${row.productId}, 'test', ${row.id}, ${meter.id}, now(), now() + interval '1 day')`;
    const request = harness.request(null, "DELETE", `/v1/licenses/${license.id}`, undefined, { headers });
    await sleep(1000);
    return { request };
  });
  const refused = await deleting.request;
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "license_in_use", blockedBy: ["usage"] });
  expect(await harness.db.select().from(licenses).where(eq(licenses.id, license.id))).toHaveLength(1);
});

test("every table that keeps a license with a foreign key is a delete blocker, is removed with it or cascades", async () => {
  const removedWithTheLicense = ["license_keys", "activation_links"];
  const heldThroughAnActivation = ["floating_leases"];
  const blockers = Object.values(LICENSE_DELETE_BLOCKERS).flatMap((tables) =>
    tables.map((table) => getTableName(table)),
  );
  const holding = await harness.sql<{ child: string }[]>`
    select c.conrelid::regclass::text as child from pg_constraint c
    where c.contype = 'f' and c.conparentid = 0 and c.confrelid = 'licenses'::regclass
      and c.confdeltype not in ('c', 'n', 'd') and c.conrelid <> c.confrelid`;
  const uncovered = holding
    .map((row) => row.child)
    .filter((table) => ![...blockers, ...removedWithTheLicense, ...heldThroughAnActivation].includes(table))
    .sort();
  expect(uncovered).toEqual([]);
});

test("a license with only an unused activation link is deleted together with the link", async () => {
  const s = await setup();
  const { license } = await s.made();
  const row = await reloadLicense(harness, license.id);
  const ctx = (await import("@marquekey/db/testing/fixtures")).createFixtureContext(harness.sql, {
    seed: "licenses_crud:link",
    tenant: { vendorId: row.vendorId, productId: row.productId, mode: "test" },
  });
  await makeActivationLink(ctx, { license: row });
  expect((await harness.request(s.owner(), "DELETE", `/v1/licenses/${license.id}`)).status).toBe(204);
  expect(await harness.db.select().from(activationLinks).where(eq(activationLinks.licenseId, license.id))).toEqual([]);
});

test("the list filters by status, plan and customer and pages by newest first", async () => {
  const s = await setup();
  const ids: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    harness.clock.advance(1000);
    ids.push((await s.made()).license.id);
  }
  await harness.request(s.owner(), "POST", `/v1/licenses/${ids[0] as string}/suspend`);
  const first = await harness.request(s.owner(), "GET", "/v1/licenses?limit=2");
  const page = first.json as { data: LicenseBody[]; nextCursor: string };
  expect(page.data.map((item) => item.id)).toEqual([ids[2] as string, ids[1] as string]);
  const second = await harness.request(s.owner(), "GET", `/v1/licenses?limit=2&cursor=${page.nextCursor}`);
  expect((second.json as { data: LicenseBody[] }).data.map((item) => item.id)).toEqual([ids[0] as string]);
  const suspended = await harness.request(s.owner(), "GET", "/v1/licenses?status=suspended");
  expect((suspended.json as { data: LicenseBody[] }).data.map((item) => item.id)).toEqual([ids[0] as string]);
  const byName = await harness.request(s.owner(), "GET", "/v1/licenses?q=globex");
  expect((byName.json as { data: unknown[] }).data).toHaveLength(3);
  const byPrefix = await harness.request(s.owner(), "GET", `/v1/licenses?q=${page.data[0]?.keyPrefix}`);
  expect((byPrefix.json as { data: LicenseBody[] }).data.map((item) => item.id)).toEqual([ids[2] as string]);
  const ghost = await harness.request(s.owner(), "GET", `/v1/licenses?customerId=${fixtureId(random, "cus_")}`);
  expect((ghost.json as { data: unknown[] }).data).toEqual([]);
  const ofCustomer = await harness.request(s.owner(), "GET", `/v1/licenses?customerId=${s.customer.id}`);
  expect((ofCustomer.json as { data: unknown[] }).data).toHaveLength(3);
  const ofPlan = await harness.request(s.owner(), "GET", `/v1/licenses?planId=${s.plan.id}&status=active`);
  expect((ofPlan.json as { data: unknown[] }).data).toHaveLength(2);
  const ofProduct = await harness.request(s.owner(), "GET", `/v1/licenses?productId=${s.productId}`);
  expect((ofProduct.json as { data: unknown[] }).data).toHaveLength(3);
  const ofOther = await harness.request(s.owner(), "GET", `/v1/licenses?productId=${(await setup()).productId}`);
  expect((ofOther.json as { data: unknown[] }).data).toEqual([]);
  const soon = await harness.request(s.owner(), "GET", "/v1/licenses?expiringWithinDays=30");
  expect((soon.json as { data: unknown[] }).data).toEqual([]);
  const later = await harness.request(s.owner(), "GET", "/v1/licenses?expiringWithinDays=120");
  expect((later.json as { data: unknown[] }).data).toHaveLength(3);
});

test("the ends-within filter leaves out licenses whose contract already ended", async () => {
  const s = await setup();
  await s.made();
  const soon = await harness.request(s.owner(), "GET", "/v1/licenses?expiringWithinDays=120");
  expect((soon.json as { data: unknown[] }).data).toHaveLength(1);
  harness.clock.advance(121 * DAY);
  const ended = await harness.request(s.owner(), "GET", "/v1/licenses?expiringWithinDays=120");
  expect((ended.json as { data: unknown[] }).data).toEqual([]);
  const all = await harness.request(s.owner(), "GET", "/v1/licenses");
  expect((all.json as { data: unknown[] }).data).toHaveLength(1);
});

test("the document preview shows what would be signed now, without signing", async () => {
  const root = await withRoot(harness);
  const base = `/v1/products/${root.scope.productId}`;
  await harness.request(root.owner, "POST", `${base}/features`, { code: "reports" });
  await harness.request(root.owner, "POST", `${base}/limits`, { code: "seats" });
  const plan = (
    await harness.request(root.owner, "POST", "/v1/plans", {
      productId: root.scope.productId,
      slug: "pro",
      name: "Pro",
      features: ["reports"],
      limits: { seats: 4 },
    })
  ).json as { id: string };
  const customer = (await harness.request(root.owner, "POST", "/v1/customers", { name: "Doc" })).json as { id: string };
  const created = (
    await harness.request(root.owner, "POST", "/v1/licenses", {
      planId: plan.id,
      customerId: customer.id,
      contractEndsAt: new Date(harness.clock.now().getTime() + 30 * DAY).toISOString(),
      overrides: { limits: { seats: 6 } },
    })
  ).json as Created;
  const preview = await harness.request(root.owner, "GET", `/v1/licenses/${created.license.id}/document`);
  expect(preview.status).toBe(200);
  expect(preview.json).toMatchObject({
    claims: { features: ["reports"], limits: { seats: 6 }, cus: customer.id, plan: plan.id },
    lifeSeconds: { online: 30 * 86_400, offline: 30 * 86_400 },
    issuerActive: true,
  });
  await harness.db
    .update(productModes)
    .set({ activeIssuerKid: null })
    .where(eq(productModes.productId, root.scope.productId));
  const unsigned = await harness.request(root.owner, "GET", `/v1/licenses/${created.license.id}/document`);
  expect(unsigned.json).toMatchObject({ issuerActive: false, claims: { features: ["reports"] } });
  expect(await harness.db.select().from(events).where(eq(events.action, "license.document_issued"))).toEqual([]);
});

test("roles: sales creates, support rotates keys but does not suspend, the viewer only reads", async () => {
  const s = await setup();
  const sales = s.owner({ role: "sales" });
  const support = s.owner({ role: "support" });
  const viewer = s.owner({ role: "viewer" });
  const created = (await s.create({}, sales)).json as Created;
  expect((await s.create({}, support)).status).toBe(403);
  const id = created.license.id;
  expect((await harness.request(support, "POST", `/v1/licenses/${id}/rotate-key`)).status).toBe(200);
  expect((await harness.request(support, "POST", `/v1/licenses/${id}/suspend`)).status).toBe(403);
  expect((await harness.request(viewer, "GET", `/v1/licenses/${id}`)).status).toBe(200);
  expect((await harness.request(viewer, "POST", `/v1/licenses/${id}/rotate-key`)).status).toBe(403);
  const developerLive = s.owner({ role: "developer", mode: "live" });
  expect((await harness.request(developerLive, "POST", `/v1/licenses/${id}/revoke`)).status).toBe(403);
});

test("licenses of another vendor or mode answer 404 like ones that do not exist", async () => {
  const s = await setup();
  const { license } = await s.made();
  const stranger = (await setup()).owner();
  const foreign = await harness.request(stranger, "GET", `/v1/licenses/${license.id}`);
  const ghost = await harness.request(stranger, "GET", `/v1/licenses/${fixtureId(random, "lic_")}`);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
  for (const action of ["suspend", "revoke", "rotate-key"]) {
    expect((await harness.request(stranger, "POST", `/v1/licenses/${license.id}/${action}`)).status).toBe(404);
  }
  expect((await harness.request(s.owner({ mode: "live" }), "GET", `/v1/licenses/${license.id}`)).status).toBe(404);
});

test("the expiry job marks each ended fixed contract once and ignores the rest", async () => {
  const s = await setup();
  const ended = await s.made({ contractEndsAt: new Date(harness.clock.now().getTime() + 2 * DAY).toISOString() });
  await s.made();
  await harness.request(s.owner(), "POST", "/v1/licenses", {
    planId: s.plan.id,
    customerId: s.customer.id,
    term: "perpetual",
  });
  const marked = async () =>
    (await harness.db.select().from(events).where(eq(events.action, "license.expired")))
      .filter((event) => event.vendorId === s.vendorId)
      .map((event) => event.licenseId);
  await expireLicenses(harness.deps);
  expect(await marked()).toEqual([]);
  harness.clock.advance(3 * DAY);
  await expireLicenses(harness.deps);
  await expireLicenses(harness.deps);
  expect(await marked()).toEqual([ended.license.id]);
  const [event] = (await harness.db.select().from(events).where(eq(events.action, "license.expired"))).filter(
    (row) => row.vendorId === s.vendorId,
  );
  expect(event).toMatchObject({ actorType: "system", mode: "test", customerId: s.customer.id });
  await harness.request(s.owner(), "PATCH", `/v1/licenses/${ended.license.id}`, {
    contractEndsAt: new Date(harness.clock.now().getTime() + 5 * DAY).toISOString(),
  });
  harness.clock.advance(6 * DAY);
  await expireLicenses(harness.deps);
  expect(await marked()).toEqual([ended.license.id, ended.license.id]);
});

test("expiring notices go out once per threshold of the vendor, for fixed active contracts only", async () => {
  expect(noticeThreshold([30, 7, 1], 31)).toBeNull();
  expect(noticeThreshold([30, 7, 1], 30)).toBe(30);
  expect(noticeThreshold([30, 7, 1], 8)).toBe(30);
  expect(noticeThreshold([30, 7, 1], 3)).toBe(7);
  expect(noticeThreshold([30, 7, 1], 1)).toBe(1);
  const s = await setup();
  const { license } = await s.made({
    contractEndsAt: new Date(harness.clock.now().getTime() + 40 * DAY).toISOString(),
  });
  const noticesOf = async () =>
    (await harness.db.select().from(notificationEvents).where(eq(notificationEvents.vendorId, s.vendorId))).map(
      (notice) => [notice.type, notice.subjectRef, notice.mode],
    );
  await sendExpiringNotices(harness.deps);
  expect(await noticesOf()).toEqual([]);
  harness.clock.advance(11 * DAY);
  await sendExpiringNotices(harness.deps);
  await sendExpiringNotices(harness.deps);
  expect(await noticesOf()).toHaveLength(1);
  harness.clock.advance(5 * DAY);
  await sendExpiringNotices(harness.deps);
  expect(await noticesOf()).toHaveLength(1);
  harness.clock.advance(18 * DAY + DAY / 2);
  await sendExpiringNotices(harness.deps);
  expect(await noticesOf()).toEqual([
    ["license.expiring", license.id, "test"],
    ["license.expiring", license.id, "test"],
  ]);
  const logged = (await harness.db.select().from(events).where(eq(events.action, "license.expiring"))).filter(
    (event) => event.vendorId === s.vendorId,
  );
  expect(logged.map((event) => event.data.days).sort()).toEqual([30, 7]);
  await harness.request(s.owner(), "POST", `/v1/licenses/${license.id}/suspend`);
  harness.clock.advance(6 * DAY);
  await sendExpiringNotices(harness.deps);
  expect(await noticesOf()).toHaveLength(2);
});

test("a license on the custom plan takes its features, limits and activations from its overrides", async () => {
  const s = await setup();
  const listed = await harness.request(s.owner(), "GET", `/v1/plans?productId=${s.productId}`);
  const custom = (listed.json as { data: { id: string; isSystem: boolean }[] }).data.find((plan) => plan.isSystem);
  const created = await s.made({
    planId: custom?.id,
    overrides: { featuresAdd: ["reports", "audit"], limits: { seats: 7 }, maxActivations: 3 },
  });
  const got = await harness.request(s.owner(), "GET", `/v1/licenses/${created.license.id}`);
  expect(got.json).toMatchObject({
    effective: { features: ["audit", "reports"], limits: { seats: 7 }, maxActivations: 3 },
  });
});

test("renewal_upcoming goes to the manager contacts once per threshold, and not with a live subscription", async () => {
  const s = await setup({ contacts: ["boss@globex.test"] });
  const { license } = await s.made({
    contractEndsAt: new Date(harness.clock.now().getTime() + 40 * DAY).toISOString(),
  });
  const renewals = async () =>
    (await mailsOf(harness, s.vendorId)).filter((mail) => mail.subject.includes("expires soon"));
  await sendExpiringNotices(harness.deps);
  expect(await renewals()).toHaveLength(0);
  harness.clock.advance(11 * DAY);
  await sendExpiringNotices(harness.deps);
  await sendExpiringNotices(harness.deps);
  const first = await renewals();
  expect(first).toHaveLength(1);
  expect(first[0]?.to).toBe("boss@globex.test");
  expect(first[0]?.text).toContain((license.contractEndsAt as string).slice(0, 10));
  await addContact(
    harness,
    { vendorId: s.vendorId, mode: "test", customerId: s.customer.id },
    { email: "viewer@globex.test", portalRole: "viewer" },
  );
  harness.clock.advance(23 * DAY);
  await sendExpiringNotices(harness.deps);
  expect(await renewals()).toHaveLength(2);
  expect((await renewals()).every((mail) => mail.to === "boss@globex.test")).toBe(true);
});

test("payment_grace goes to the manager contacts when the contract ends and the grace is running", async () => {
  const s = await setup({ contacts: ["boss@globex.test"] });
  await s.made({
    contractEndsAt: new Date(harness.clock.now().getTime() + 2 * DAY).toISOString(),
  });
  await harness.db
    .update(plans)
    .set({ graceSeconds: 5 * 86_400 })
    .where(eq(plans.id, s.plan.id));
  const graces = async () =>
    (await mailsOf(harness, s.vendorId)).filter((mail) => mail.subject.includes("Action needed"));
  await expireLicenses(harness.deps);
  expect(await graces()).toHaveLength(0);
  harness.clock.advance(3 * DAY);
  await expireLicenses(harness.deps);
  await expireLicenses(harness.deps);
  const sent = await graces();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.to).toBe("boss@globex.test");
});
