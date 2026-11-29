import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenseDocuments, licenses } from "@marquekey/db/licenses";
import { planEntitlements } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { makeProductFeature, makeProductHost } from "@marquekey/db/testing/products.factory";
import { OFFLINE_NBF_BACKDATE_SECONDS } from "@marquekey/format/sign";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import type { Tx } from "../infra/context.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { markRestored } from "../instance-backups/instance-backups.restore.ts";
import {
  installCeiling,
  type LicenseSetup,
  PLAN_LIFE,
  reloadActivation,
  verifyEverywhere,
  withActivation,
  withLicense,
} from "../licenses/testing/licenses.fixtures.ts";
import { type ActivationRow, activationDocumentStatus, refreshActivationDocument } from "./activations.documents.ts";

const harness = useHarness("activation_documents");
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7Q0PERAT0R0000000000",
  mode: "test",
  resellerId: null,
  isOperator: true,
};

function claimsOf(bundle: string | null): Record<string, unknown> {
  const [, , leaf = ""] = (bundle ?? "").split("~");
  const [, payload = ""] = leaf.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

function refresh(activation: ActivationRow) {
  return harness.db.transaction((tx: Tx) => refreshActivationDocument(harness.deps, tx, activation));
}

async function documentsOf(setup: LicenseSetup) {
  return harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.licenseId, setup.license.id));
}

async function issued(setup: LicenseSetup) {
  const activation = await withActivation(harness, setup);
  const first = await refresh(activation);
  expect(first).toMatchObject({ changed: true, reason: "missing" });
  return reloadActivation(harness, activation.id);
}

async function revokeActive(setup: LicenseSetup) {
  const revoked = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  expect(revoked.status).toBe(200);
  return (revoked.json as { activeKid: string }).activeKid;
}

test("a refresh returns the stored bundle while nothing changed, without signing", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  expect(activation.documentKid).toBe(setup.activeKid);
  const again = await refresh(activation);
  expect(again).toMatchObject({ changed: false, reason: null, bundle: activation.bundle });
  expect(again.renewAfter?.getTime()).toBe(harness.clock.now().getTime() + (PLAN_LIFE / 2) * 1000);
  expect(await documentsOf(setup)).toHaveLength(1);
  expect((await verifyEverywhere(harness, setup, { bundle: activation.bundle ?? "", jkt: setup.jkt })).result).toBe(
    "valid",
  );
});

test("a new revision of the license signs a new document", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  await harness.db.update(licenses).set({ revision: 2 }).where(eq(licenses.id, setup.license.id));
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "terms" });
  expect(refreshed.bundle).not.toBe(activation.bundle);
  const stored = await reloadActivation(harness, activation.id);
  expect(stored).toMatchObject({ bundle: refreshed.bundle, documentKid: setup.activeKid });
  expect(stored.documentJti).not.toBe(activation.documentJti);
  expect(stored.documentTermsHash).not.toBe(activation.documentTermsHash);
  expect(await documentsOf(setup)).toHaveLength(2);
});

test("editing the plan or the catalog behind a wildcard changes the signed terms", async () => {
  const setup = await withLicense(harness);
  let activation = await issued(setup);
  await harness.db.insert(planEntitlements).values({
    ...setup.scope,
    planId: setup.plan.id,
    kind: "limit",
    key: "servers",
    value: 4,
  });
  expect(await refresh(activation)).toMatchObject({ changed: true, reason: "terms" });
  activation = await reloadActivation(harness, activation.id);
  expect(claimsOf(activation.bundle).limits).toEqual({ seats: 25, servers: 4 });
  await makeProductFeature(setup.ctx, { key: "exports" });
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "terms" });
  expect(claimsOf(refreshed.bundle).features).toEqual(["audit", "exports", "reports"]);
});

test("a new src of the product signs a new document with it", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  const host = await makeProductHost(setup.ctx, { verifiedAt: harness.clock.now() });
  await harness.db
    .update(products)
    .set({ srcUrl: `https://${host.host}` })
    .where(eq(products.id, setup.scope.productId));
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "src" });
  expect(claimsOf(refreshed.bundle).src).toBe(`https://${host.host}`);
  const moved = await reloadActivation(harness, activation.id);
  expect(await refresh(moved)).toMatchObject({ changed: false });
  await harness.db
    .update(products)
    .set({ srcUrl: `https://${host.host}:8443` })
    .where(eq(products.id, setup.scope.productId));
  const ported = await refresh(moved);
  expect(ported).toMatchObject({ changed: true, reason: "src" });
  expect(claimsOf(ported.bundle).src).toBe(`https://${host.host}:8443`);
});

test("rotating the issuer signs a new document with the new kid", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  const rotated = await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`);
  const kid = (rotated.json as { issuer: { kid: string } }).issuer.kid;
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "kid" });
  expect(claimsOf(refreshed.bundle).iss).toBe(kid);
});

test("a document is renewed once its renewAfter passes, not a second before", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  harness.clock.advance((PLAN_LIFE / 2 - 1) * 1000);
  expect(await refresh(activation)).toMatchObject({ changed: false });
  harness.clock.advance(1000);
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "renew" });
  expect(claimsOf(refreshed.bundle).iat).toBe(numericDate(harness.clock.now()));
});

test("the refresh of a document whose issuer was revoked returns the new bundle in the same response", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  const newKid = await revokeActive(setup);
  const status = await harness.db.transaction((tx: Tx) =>
    activationDocumentStatus(harness.deps, tx, activation, setup.license),
  );
  expect(status.change).toBe("issuer_revoked");
  expect(await documentsOf(setup)).toHaveLength(1);
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  expect(claimsOf(refreshed.bundle).iss).toBe(newKid);
  expect(refreshed.bundle?.split("~")).toHaveLength(4);
  const verified = await verifyEverywhere(harness, setup, { bundle: refreshed.bundle ?? "", jkt: setup.jkt });
  expect(verified.result).toBe("valid");
});

test("a suspended license gets the same document signed again by the new issuer, and nothing otherwise", async () => {
  const contractEndsAt = new Date(harness.clock.now().getTime() + 365 * SECONDS.day * 1000);
  const setup = await withLicense(harness, { license: { term: "fixed", contractEndsAt } });
  const activation = await issued(setup);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  harness.clock.advance(SECONDS.day * 1000);
  expect(await refresh(activation)).toEqual({ changed: false, reason: null, bundle: null, renewAfter: null });
  const newKid = await revokeActive(setup);
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  const { iss: oldIss, jti: oldJti, ...before } = claimsOf(activation.bundle);
  const { iss, jti, ...after } = claimsOf(refreshed.bundle);
  expect(iss).toBe(newKid);
  expect(oldIss).toBe(setup.activeKid);
  expect(jti).not.toBe(oldJti);
  expect(after).toEqual(before);
  expect(after).toMatchObject({ cte: numericDate(contractEndsAt), grace: expect.any(Number) });
  expect(after).not.toHaveProperty("term");
  const stored = await reloadActivation(harness, activation.id);
  expect(stored).toMatchObject({ documentKid: newKid, documentTermsHash: activation.documentTermsHash });
  expect(stored.documentExpiresAt).toEqual(activation.documentExpiresAt);
  const verified = await verifyEverywhere(harness, setup, {
    bundle: refreshed.bundle ?? "",
    jkt: setup.jkt,
  });
  expect(verified.result).toBe("valid");
  expect(await refresh(await reloadActivation(harness, activation.id))).toMatchObject({ changed: false });
});

test("a revoked license or a deactivated activation never get a bundle", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  await revokeActive(setup);
  await harness.db.update(licenses).set({ status: "revoked" }).where(eq(licenses.id, setup.license.id));
  expect(await refresh(activation)).toMatchObject({ changed: false, bundle: null });
  const other = await withLicense(harness);
  const deactivated = await issued(other);
  await harness.db
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: harness.clock.now() })
    .where(and(eq(activations.id, deactivated.id)));
  await harness.db.update(licenses).set({ revision: 5 }).where(eq(licenses.id, other.license.id));
  expect(await refresh(await reloadActivation(harness, deactivated.id))).toMatchObject({
    changed: false,
    bundle: null,
  });
});

test("an offline activation gets the offline life and starts one day back", async () => {
  const setup = await withLicense(harness, { plan: { offlineDocumentSeconds: 3 * PLAN_LIFE } });
  const activation = await withActivation(harness, setup);
  await harness.db.update(activations).set({ isOffline: true }).where(eq(activations.id, activation.id));
  const refreshed = await refresh(await reloadActivation(harness, activation.id));
  const now = numericDate(harness.clock.now());
  expect(claimsOf(refreshed.bundle)).toMatchObject({
    nbf: now - OFFLINE_NBF_BACKDATE_SECONDS,
    exp: now + 3 * PLAN_LIFE,
  });
});

test("a re-signed document is narrowed to the ceiling of the new issuer, with license.limit_clamped", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  const newKid = await revokeActive(setup);
  await installCeiling(
    harness,
    setup,
    { features: ["reports"], limits: { seats: 10 }, mdl: 400 * SECONDS.day },
    undefined,
    newKid,
  );
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  expect(claimsOf(refreshed.bundle)).toMatchObject({
    iss: newKid,
    features: ["reports"],
    limits: { seats: 10 },
    exp: claimsOf(activation.bundle).exp,
  });
  const stored = await reloadActivation(harness, activation.id);
  expect(stored.documentTermsHash).not.toBe(activation.documentTermsHash);
  const clamped = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "license.limit_clamped")));
  expect(clamped.map((event) => event.data)).toEqual([
    {
      licenseId: setup.license.id,
      activationId: activation.id,
      kid: newKid,
      clamped: [{ limit: "seats", requested: 25, signed: 10 }],
      resellerId: null,
      issuerKid: newKid,
    },
  ]);
  const verified = await verifyEverywhere(harness, setup, { bundle: refreshed.bundle ?? "", jkt: setup.jkt });
  expect(verified).toMatchObject({ result: "valid", features: ["reports"], limits: { seats: 10 } });
});

test("a re-signed document is cut to the mdl of the new certificate so it still verifies", async () => {
  const contractEndsAt = new Date(harness.clock.now().getTime() + 365 * SECONDS.day * 1000);
  const setup = await withLicense(harness, {
    plan: { documentSeconds: 90 * SECONDS.day },
    license: { term: "fixed", contractEndsAt },
  });
  const activation = await issued(setup);
  const before = claimsOf(activation.bundle) as { iat: number; exp: number };
  expect(before.exp - before.iat).toBe(90 * SECONDS.day);
  await harness.db
    .update(licenses)
    .set({ status: "suspended", suspensionReason: "manual" })
    .where(eq(licenses.id, setup.license.id));
  const newKid = await revokeActive(setup);
  await installCeiling(harness, setup, { features: ["*"], limits: {}, mdl: 30 * SECONDS.day }, undefined, newKid);
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  expect(claimsOf(refreshed.bundle)).toMatchObject({
    iss: newKid,
    iat: before.iat,
    exp: before.iat + 30 * SECONDS.day,
  });
  const verified = await verifyEverywhere(harness, setup, { bundle: refreshed.bundle ?? "", jkt: setup.jkt });
  expect(verified.result).toBe("valid");
});

test("while signing is paused the owner can still revoke and rotate issuers, but documents wait for the review", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  await markRestored(harness.deps, { backupId: "bkp_paused", createdAt: harness.clock.now().toISOString() });
  const newKid = await revokeActive(setup);
  await expect(refresh(activation)).rejects.toMatchObject({ code: "issuer_unavailable" });
  const rotated = await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`);
  expect(rotated.status).toBe(200);
  const rotatedKid = (rotated.json as { issuer: { kid: string } }).issuer.kid;
  expect(rotatedKid).not.toBe(newKid);
  const pending = await harness.request(OPERATOR, "GET", "/v1/restores/pending");
  const restoreId = (pending.json as { restore: { id: string } }).restore.id;
  expect((await harness.request(OPERATOR, "POST", `/v1/restores/${restoreId}/trust-review`)).status).toBe(200);
  const refreshed = await refresh(activation);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  expect(claimsOf(refreshed.bundle).iss).toBe(rotatedKid);
});

test("a deactivated activation and an epoch_conflict copy get their document signed again when the issuer is revoked", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  await harness.db
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: harness.clock.now() })
    .where(eq(activations.id, activation.id));
  const deactivated = await reloadActivation(harness, activation.id);
  const resignOnly = { resignOnly: true };
  const resign = (row: ActivationRow) =>
    harness.db.transaction((tx: Tx) => refreshActivationDocument(harness.deps, tx, row, resignOnly));
  expect(await resign(deactivated)).toMatchObject({ changed: false, bundle: null });
  expect(await refresh(deactivated)).toMatchObject({ changed: false, bundle: null });
  const newKid = await revokeActive(setup);
  const license = (await harness.db.select().from(licenses).where(eq(licenses.id, setup.license.id)))[0];
  if (!license) {
    throw new Error("license");
  }
  const status = await harness.db.transaction((tx: Tx) =>
    activationDocumentStatus(harness.deps, tx, deactivated, license, resignOnly),
  );
  expect(status.change).toBe("issuer_revoked");
  const refreshed = await resign(deactivated);
  expect(refreshed).toMatchObject({ changed: true, reason: "issuer_revoked" });
  const { iss, jti: _jti, ...after } = claimsOf(refreshed.bundle);
  const { iss: _oldIss, jti: _oldJti, ...before } = claimsOf(activation.bundle);
  expect(iss).toBe(newKid);
  expect(after).toEqual(before);
});

test("a refresh bound to a request signs a new document even when nothing changed, and keeps the req", async () => {
  const setup = await withLicense(harness);
  const activation = await issued(setup);
  harness.clock.advance(SECONDS.minute * 1000);
  const req = "4l3thjrTvyQhqVK3RwzYPIvjyXySa8GfaT_cT_-0Zko";
  const refreshed = await harness.db.transaction((tx: Tx) =>
    refreshActivationDocument(harness.deps, tx, activation, { req }),
  );
  expect(refreshed).toMatchObject({ changed: true, reason: "request" });
  expect(claimsOf(refreshed.bundle).req).toBe(req);
  expect(await refresh(await reloadActivation(harness, activation.id))).toMatchObject({ changed: false });
});
