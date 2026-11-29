import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { subscriptions } from "@marquekey/db/subscriptions";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicenseCommercial } from "@marquekey/db/testing/license-commercial.factory";
import { pgFailure } from "@marquekey/db/testing/pg-errors";
import { makeSupportLevel } from "@marquekey/db/testing/store-pricing.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { refreshActivationDocument } from "../activations/activations.documents.ts";
import type { Tx } from "../infra/context.ts";
import { useHarness } from "../infra/testing.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import {
  installCeiling,
  reloadActivation,
  verifyEverywhere,
  withActivation,
  withLicense,
} from "./testing/licenses.fixtures.ts";

const harness = useHarness("license_commercial");
const random = seededRandom("license_commercial");
const DAY = 86_400_000;

function claimsOf(bundle: string | null): Record<string, unknown> {
  const [, , leaf = ""] = (bundle ?? "").split("~");
  const [, payload = ""] = leaf.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

async function salesSetup() {
  const root = await withRoot(harness);
  const ctx = createFixtureContext(harness.sql, { seed: `commercial:${root.scope.productId}`, tenant: root.scope });
  await makeSupportLevel(ctx, { key: "priority", rank: 2 });
  await makeSupportLevel(ctx, { key: "basic", rank: 0 });
  await makeSupportLevel(ctx, { key: "archived", rank: 0, archivedAt: harness.clock.now() });
  const base = `/v1/products/${root.scope.productId}`;
  await harness.request(root.owner, "POST", `${base}/features`, { code: "reports" });
  for (const code of ["seats", "projects"]) {
    await harness.request(root.owner, "POST", `${base}/limits`, { code });
  }
  const plan = (
    await harness.request(root.owner, "POST", "/v1/plans", {
      productId: root.scope.productId,
      slug: "pro",
      name: "Pro",
      features: ["reports"],
      limits: { seats: 10 },
    })
  ).json as { id: string };
  const customer = (await harness.request(root.owner, "POST", "/v1/customers", { name: "Initech" })).json as {
    id: string;
  };
  const create = (extra: Record<string, unknown> = {}) =>
    harness.request(root.owner, "POST", "/v1/licenses", {
      planId: plan.id,
      customerId: customer.id,
      contractEndsAt: new Date(harness.clock.now().getTime() + 30 * DAY).toISOString(),
      ...extra,
    });
  return { root, create };
}

async function refreshed(activationId: string) {
  const activation = await reloadActivation(harness, activationId);
  return harness.db.transaction((tx: Tx) => refreshActivationDocument(harness.deps, tx, activation));
}

test("a license created by the API carries its commercial terms, sales by default", async () => {
  const { root, create } = await salesSetup();
  const plain = await create();
  expect(plain.status).toBe(201);
  const plainId = (plain.json as { license: { id: string } }).license.id;
  const defaults = await harness.request(root.owner, "GET", `/v1/licenses/${plainId}/commercial`);
  expect(defaults.status).toBe(200);
  expect(defaults.json).toMatchObject({
    licenseId: plainId,
    channel: "sales",
    providerId: null,
    supportLevel: "basic",
    priceAmount: null,
    currency: "usd",
    interval: null,
    supportAmount: 0,
    addons: { limit: {} },
    storePlanId: null,
  });
  const negotiated = await create({
    commercial: {
      priceAmount: 240_000,
      currency: "eur",
      interval: "P1Y",
      supportLevel: "priority",
      supportAmount: 5_000,
      addons: { limit: { seats: 3 } },
    },
  });
  expect(negotiated.status).toBe(201);
  const id = (negotiated.json as { license: { id: string } }).license.id;
  expect((await harness.request(root.owner, "GET", `/v1/licenses/${id}/commercial`)).json).toMatchObject({
    channel: "sales",
    priceAmount: 240_000,
    currency: "eur",
    interval: "P1Y",
    supportLevel: "priority",
    supportAmount: 5_000,
    addons: { limit: { seats: 3 } },
  });
  expect((await harness.request(root.owner, "GET", `/v1/licenses/${id}`)).json).toMatchObject({
    effective: { limits: { seats: 13 } },
  });
  expect((await harness.request(root.owner, "GET", `/v1/licenses/${id}/document`)).json).toMatchObject({
    claims: { limits: { seats: 13 } },
  });
});

test("commercial terms are checked before anything is written", async () => {
  const { root, create } = await salesSetup();
  const before = await harness.db.select().from(licenses).where(eq(licenses.vendorId, root.scope.vendorId));
  const unbounded = await create({ commercial: { addons: { limit: { projects: 2 } } } });
  expect(unbounded.status).toBe(422);
  expect(unbounded.json).toMatchObject({ code: "invalid_terms", unboundedAddons: ["projects"] });
  const level = await create({ commercial: { supportLevel: "platinum" } });
  expect(level.json).toMatchObject({ code: "invalid_request" });
  await installCeiling(harness, root, { features: ["reports"], limits: { seats: 12 }, mdl: 400 * 86_400 });
  const beyond = await create({ commercial: { addons: { limit: { seats: 3 } } } });
  expect(beyond.status).toBe(422);
  expect(beyond.json).toMatchObject({ code: "exceeds_issuer_certificate" });
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, root.scope.vendorId))).toEqual(before);
  expect((await create({ commercial: { addons: { limit: { seats: 2 } } } })).status).toBe(201);
});

test("PUT replaces the commercial terms, logs license.updated once and refuses revoked licenses", async () => {
  const { root, create } = await salesSetup();
  const id = ((await create()).json as { license: { id: string } }).license.id;
  const path = `/v1/licenses/${id}/commercial`;
  const body = { priceAmount: 9_900, currency: "usd", interval: "P1M", addons: { limit: { seats: 5 } } };
  const put = await harness.request(root.owner, "PUT", path, body);
  expect(put.status).toBe(200);
  expect(put.json).toMatchObject({
    channel: "sales",
    priceAmount: 9_900,
    interval: "P1M",
    addons: { limit: { seats: 5 } },
  });
  expect((await harness.request(root.owner, "PUT", path, body)).status).toBe(200);
  const updated = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.licenseId, id), eq(events.action, "license.updated")));
  expect(updated.map((event) => event.data)).toEqual([
    { licenseId: id, changed: ["commercial"], annualAmount: { from: 0, to: 0 }, resellerId: null, issuerKid: null },
  ]);
  const cleared = await harness.request(root.owner, "PUT", path, {});
  expect(cleared.json).toMatchObject({ priceAmount: null, interval: null, addons: { limit: {} } });
  expect((await harness.request(root.owner, "POST", `/v1/licenses/${id}/revoke`)).status).toBe(200);
  expect((await harness.request(root.owner, "PUT", path, body)).json).toMatchObject({ code: "invalid_transition" });
});

test("moving a store license to sales needs no live subscription", async () => {
  const setup = await withLicense(harness);
  await makeLicenseCommercial(setup.ctx, { license: setup.license, channel: "store" });
  const connection = await makeStripeConnection(setup.ctx);
  const subscription = await makeSubscription(setup.ctx, { license: setup.license, connection });
  const path = `/v1/licenses/${setup.license.id}/commercial`;
  const refused = await harness.request(setup.owner, "PUT", path, { priceAmount: 1_000 });
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "subscription_active" });
  expect((await harness.request(setup.owner, "GET", path)).json).toMatchObject({ channel: "store" });
  await harness.db.update(subscriptions).set({ status: "canceled" }).where(eq(subscriptions.id, subscription.id));
  const moved = await harness.request(setup.owner, "PUT", path, { priceAmount: 1_000 });
  expect(moved.json).toMatchObject({ channel: "sales", priceAmount: 1_000 });
});

test("the issuer signs the plan limit plus the add-on units, clamped to the certificate with license.limit_clamped", async () => {
  const setup = await withLicense(harness);
  const activation = await withActivation(harness, setup);
  const first = await refreshed(activation.id);
  expect(first).toMatchObject({ changed: true, reason: "missing" });
  expect(claimsOf(first.bundle).limits).toEqual({ seats: 25 });
  const path = `/v1/licenses/${setup.license.id}/commercial`;
  const put = await harness.request(setup.owner, "PUT", path, { addons: { limit: { seats: 5 } } });
  expect(put.status).toBe(200);
  const added = await refreshed(activation.id);
  expect(added).toMatchObject({ changed: true, reason: "terms" });
  expect(claimsOf(added.bundle).limits).toEqual({ seats: 30 });
  expect(await verifyEverywhere(harness, setup, { bundle: added.bundle ?? "", jkt: setup.jkt })).toMatchObject({
    result: "valid",
    limits: { seats: 30 },
  });
  expect(await refreshed(activation.id)).toMatchObject({ changed: false });
  await installCeiling(harness, setup, { features: ["*"], limits: { seats: 28 }, mdl: 400 * SECONDS.day });
  const clamped = await refreshed(activation.id);
  expect(clamped.changed).toBe(true);
  expect(claimsOf(clamped.bundle).limits).toEqual({ seats: 28 });
  const logged = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.licenseId, setup.license.id), eq(events.action, "license.limit_clamped")));
  expect(logged.map((event) => (event.data as { clamped: unknown }).clamped)).toEqual([
    [{ limit: "seats", requested: 30, signed: 28 }],
  ]);
  const refused = await harness.request(setup.owner, "PUT", path, { addons: { limit: { seats: 4 } } });
  expect(refused.json).toMatchObject({ code: "exceeds_issuer_certificate" });
});

test("no path creates a license without its commercial terms, nor removes them from a living license", async () => {
  const setup = await withLicense(harness);
  const customer = await makeCustomer(setup.ctx);
  const bare = {
    id: fixtureId(random, "lic_"),
    ...setup.scope,
    customerId: customer.id,
    planId: setup.plan.id,
    status: "active" as const,
    term: "perpetual" as const,
  };
  expect(await pgFailure(harness.db.insert(licenses).values(bare))).toEqual({
    code: "23514",
    constraint: "license_commercial_required",
  });
  expect(
    await pgFailure(
      harness.db.transaction(async (tx: Tx) => {
        await tx.insert(licenses).values(bare);
      }),
    ),
  ).toEqual({ code: "23514", constraint: "license_commercial_required" });
  expect(await harness.db.select().from(licenses).where(eq(licenses.id, bare.id))).toEqual([]);
  const own = and(
    eq(licenseCommercial.vendorId, setup.scope.vendorId),
    eq(licenseCommercial.licenseId, setup.license.id),
  );
  expect(await pgFailure(harness.db.delete(licenseCommercial).where(own))).toEqual({
    code: "23514",
    constraint: "license_commercial_required",
  });
  expect(await harness.request(setup.owner, "DELETE", `/v1/licenses/${setup.license.id}`)).toMatchObject({
    status: 204,
  });
  expect(await harness.db.select().from(licenseCommercial).where(own)).toEqual([]);
});
