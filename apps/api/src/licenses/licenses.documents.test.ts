import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { instanceRestores } from "@marquekey/db/instance-backups";
import { licenseDocuments, licenseOverrides } from "@marquekey/db/licenses";
import { planEntitlements } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { OFFLINE_NBF_BACKDATE_SECONDS, ONLINE_NBF_BACKDATE_SECONDS } from "@marquekey/format/sign";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "../infra/context.ts";
import { useHarness } from "../infra/testing.ts";
import { markRestored } from "../instance-backups/instance-backups.restore.ts";
import { withProduct } from "../trust/testing/trust.fixtures.ts";
import {
  documentWindow,
  issueLicenseDocument,
  type LicenseRow,
  renewAfterFractionOf,
  signedLimits,
} from "./licenses.documents.ts";
import {
  installCeiling,
  type LicenseSetup,
  PLAN_GRACE,
  PLAN_LIFE,
  verifyEverywhere,
  withLicense,
} from "./testing/licenses.fixtures.ts";

const harness = useHarness("license_documents");

function claimsOf(bundle: string): Record<string, unknown> {
  const [, , leaf = ""] = bundle.split("~");
  const [, payload = ""] = leaf.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

function issue(
  setup: LicenseSetup,
  options: { license?: LicenseRow; channel?: "online" | "offline"; req?: string; previousTermsHash?: string } = {},
) {
  const license = options.license ?? setup.license;
  return harness.db.transaction(async (tx: Tx) =>
    issueLicenseDocument(harness.deps, tx, {
      license,
      activationId: null,
      instanceJkt: setup.jkt,
      channel: options.channel ?? "online",
      ...(options.req === undefined ? {} : { req: options.req }),
      previousTermsHash: options.previousTermsHash ?? null,
      renewAfterFraction: await renewAfterFractionOf(tx, license),
    }),
  );
}

const WINDOW = {
  now: new Date("2026-01-01T00:00:00Z"),
  lifeSeconds: PLAN_LIFE,
  mdl: 400 * SECONDS.day,
  certificateExp: new Date("2027-01-01T00:00:00Z"),
  cte: undefined,
  channel: "online" as const,
  renewAfterFraction: 0.5,
};
const IAT = numericDate(WINDOW.now);

test("an issued document verifies with the TypeScript and Go verifiers and leaves its row in license_documents", async () => {
  const contractEnd = new Date(harness.clock.now().getTime() + 365 * SECONDS.day * 1000);
  const setup = await withLicense(harness, {
    license: { term: "fixed", contractEndsAt: contractEnd, metadata: { region: "eu" } },
    plan: { metadata: { tier: "gold" }, msv: 2 },
  });
  const issued = await issue(setup);
  const claims = claimsOf(issued.bundle);
  const iat = numericDate(harness.clock.now());
  expect(claims).toMatchObject({
    iss: setup.activeKid,
    aud: setup.scope.productId,
    sub: setup.license.id,
    jti: issued.jti,
    mod: "test",
    cnf: { jkt: setup.jkt },
    iat,
    nbf: iat - ONLINE_NBF_BACKDATE_SECONDS,
    exp: iat + PLAN_LIFE,
    grace: PLAN_GRACE,
    cte: numericDate(contractEnd),
    plan: setup.plan.id,
    cus: setup.license.customerId,
    features: ["audit", "reports"],
    limits: { seats: 25 },
    src: harness.deps.config.MARQUEKEY_PUBLIC_URL,
    meta: { tier: "gold", region: "eu" },
    msv: 2,
  });
  expect(claims).not.toHaveProperty("cus_name");
  expect(claims).not.toHaveProperty("term");
  expect(claims).not.toHaveProperty("req");
  const verified = await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt });
  expect(verified).toMatchObject({ result: "valid", features: ["audit", "reports"], limits: { seats: 25 } });
  const [row] = await harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.jti, issued.jti));
  expect(row).toMatchObject({
    vendorId: setup.scope.vendorId,
    productId: setup.scope.productId,
    mode: "test",
    licenseId: setup.license.id,
    activationId: null,
    kid: setup.activeKid,
    termsHash: issued.termsHash,
    req: null,
    srcHost: null,
    iat: fromNumericDate(iat),
    exp: fromNumericDate(iat + PLAN_LIFE),
  });
  expect(issued.renewAfter).toEqual(fromNumericDate(iat + PLAN_LIFE / 2));
  const issuedEvents = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "license.document_issued")));
  expect(issuedEvents.map((event) => event.data)).toEqual([
    {
      licenseId: setup.license.id,
      jti: issued.jti,
      kid: setup.activeKid,
      activationId: null,
      resigned: false,
      resellerId: null,
      issuerKid: setup.activeKid,
    },
  ]);
});

test("the wildcard expands to the sellable features of the catalog that are not archived, with the overrides applied", async () => {
  const setup = await withLicense(harness);
  await harness.db.insert(licenseOverrides).values({
    ...setup.scope,
    licenseId: setup.license.id,
    featuresAdd: ["legacy_export"],
    featuresRemove: ["audit"],
    limits: { seats: 40, servers: 3 },
  });
  const claims = claimsOf((await issue(setup)).bundle);
  expect(claims.features).toEqual(["legacy_export", "reports"]);
  expect(claims.limits).toEqual({ seats: 40, servers: 3 });
  expect(JSON.stringify(claims)).not.toContain('"*"');
});

test("a license on the custom plan signs the features and limits of its overrides", async () => {
  const setup = await withLicense(harness, { plan: { slug: "custom", isSystem: true, sellable: false } });
  await harness.db
    .delete(planEntitlements)
    .where(and(eq(planEntitlements.vendorId, setup.scope.vendorId), eq(planEntitlements.planId, setup.plan.id)));
  await harness.db.insert(licenseOverrides).values({
    ...setup.scope,
    licenseId: setup.license.id,
    featuresAdd: ["reports"],
    limits: { seats: 12 },
  });
  const issued = await issue(setup);
  const claims = claimsOf(issued.bundle);
  expect(claims.features).toEqual(["reports"]);
  expect(claims.limits).toEqual({ seats: 12 });
  expect((await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt })).result).toBe("valid");
});

test("the customer name is signed only when the product turns it on", async () => {
  const setup = await withLicense(harness, { customerName: "Ünïcøde Labs" });
  expect(claimsOf((await issue(setup)).bundle)).not.toHaveProperty("cus_name");
  await harness.db.update(products).set({ customerNameInDocument: true }).where(eq(products.id, setup.scope.productId));
  const issued = await issue(setup);
  expect(claimsOf(issued.bundle).cus_name).toBe("Ünïcøde Labs");
  expect((await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt })).result).toBe("valid");
  const long = await withLicense(harness, { customerName: "ø".repeat(150) });
  await harness.db.update(products).set({ customerNameInDocument: true }).where(eq(products.id, long.scope.productId));
  expect(claimsOf((await issue(long)).bundle).cus_name).toBe("ø".repeat(100));
});

test("exp is the life of the plan unless the contract end or the certificate come first, and never beyond mdl", () => {
  expect(documentWindow(WINDOW)).toEqual({
    iat: IAT,
    nbf: IAT - SECONDS.day,
    exp: IAT + PLAN_LIFE,
    renewAfter: IAT + PLAN_LIFE / 2,
  });
  expect(documentWindow({ ...WINDOW, cte: IAT + PLAN_LIFE - 1 }).exp).toBe(IAT + PLAN_LIFE - 1);
  expect(documentWindow({ ...WINDOW, cte: IAT + PLAN_LIFE }).exp).toBe(IAT + PLAN_LIFE);
  expect(documentWindow({ ...WINDOW, cte: IAT + PLAN_LIFE + 1 }).exp).toBe(IAT + PLAN_LIFE);
  const certificateExp = fromNumericDate(IAT + PLAN_LIFE - 1);
  expect(documentWindow({ ...WINDOW, certificateExp }).exp).toBe(IAT + PLAN_LIFE - 1);
  expect(documentWindow({ ...WINDOW, certificateExp: fromNumericDate(IAT + PLAN_LIFE) }).exp).toBe(IAT + PLAN_LIFE);
  expect(documentWindow({ ...WINDOW, mdl: PLAN_LIFE - 1 })).toMatchObject({
    exp: IAT + PLAN_LIFE - 1,
    renewAfter: IAT + Math.floor((PLAN_LIFE - 1) / 2),
  });
  expect(documentWindow({ ...WINDOW, mdl: PLAN_LIFE }).exp).toBe(IAT + PLAN_LIFE);
});

test("renewAfter is the configured share of the effective life, so a shortened document renews before it expires", () => {
  expect(documentWindow({ ...WINDOW, renewAfterFraction: 0.2 }).renewAfter).toBe(IAT + PLAN_LIFE * 0.2);
  expect(documentWindow({ ...WINDOW, lifeSeconds: 7, renewAfterFraction: 0.5 }).renewAfter).toBe(IAT + 3);
  const nearEnd = documentWindow({ ...WINDOW, cte: IAT + 60, renewAfterFraction: 0.9 });
  expect(nearEnd).toMatchObject({ exp: IAT + 60, renewAfter: IAT + 54 });
  const shortened = documentWindow({ ...WINDOW, certificateExp: fromNumericDate(IAT + 1000) });
  expect(shortened).toMatchObject({ exp: IAT + 1000, renewAfter: IAT + 500 });
});

test("offline documents use the offline life and start one day back", async () => {
  expect(documentWindow({ ...WINDOW, channel: "offline" }).nbf).toBe(IAT - 86_400);
  const setup = await withLicense(harness, { plan: { offlineDocumentSeconds: 90 * SECONDS.day } });
  const req = "lkbQF8DWS48aozkxni-jkvq3zeX1RpErRNR0QIV1otg";
  const issued = await issue(setup, { channel: "offline", req });
  const claims = claimsOf(issued.bundle);
  const iat = numericDate(harness.clock.now());
  expect(claims).toMatchObject({ nbf: iat - OFFLINE_NBF_BACKDATE_SECONDS, exp: iat + 90 * SECONDS.day, req });
  const before = numericDate(harness.clock.now()) - OFFLINE_NBF_BACKDATE_SECONDS;
  const verified = await verifyEverywhere(harness, setup, {
    bundle: issued.bundle,
    jkt: setup.jkt,
    now: before,
    recentReqs: [req],
  });
  expect(verified.result).toBe("valid");
  const [row] = await harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.jti, issued.jti));
  expect(row?.req).toBe(req);
  const online = await withLicense(harness);
  expect(claimsOf((await issue(online, { channel: "offline" })).bundle).exp).toBe(iat + PLAN_LIFE);
});

test("a license whose contract already ended gets no document", async () => {
  const setup = await withLicense(harness, {
    license: { term: "fixed", contractEndsAt: harness.clock.now() },
  });
  await expect(issue(setup)).rejects.toMatchObject({ code: "license_ended" });
});

test("limits are the plan with its overrides and limit add-ons, clamped to the certificate", () => {
  expect(
    signedLimits({
      plan: { seats: 10, servers: 2, storage: 5 },
      overrides: { seats: 35 },
      addons: { storage: 3, servers: 1, unbounded: 4 },
      ceiling: { seats: 32, servers: 2, projects: 7 },
    }),
  ).toEqual({
    limits: { projects: 7, seats: 32, servers: 2, storage: 8 },
    clamped: [
      { limit: "seats", requested: 35, signed: 32 },
      { limit: "servers", requested: 3, signed: 2 },
      { limit: "projects", requested: null, signed: 7 },
    ],
  });
});

test("a lower certificate ceiling clamps limits with license.limit_clamped and leaves features outside unsigned", async () => {
  const setup = await withLicense(harness);
  await installCeiling(harness, setup, {
    features: ["reports"],
    limits: { seats: 10, servers: 2 },
    mdl: 10 * SECONDS.day,
  });
  const issued = await issue(setup);
  const claims = claimsOf(issued.bundle);
  const iat = numericDate(harness.clock.now());
  expect(claims).toMatchObject({
    features: ["reports"],
    limits: { seats: 10, servers: 2 },
    exp: iat + 10 * SECONDS.day,
  });
  const verified = await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt });
  expect(verified).toMatchObject({ result: "valid", limits: { seats: 10, servers: 2 } });
  const clampedEvents = () =>
    harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "license.limit_clamped")));
  expect((await clampedEvents()).map((event) => event.data)).toEqual([
    {
      licenseId: setup.license.id,
      activationId: null,
      kid: setup.activeKid,
      clamped: [
        { limit: "seats", requested: 25, signed: 10 },
        { limit: "servers", requested: null, signed: 2 },
      ],
      resellerId: null,
      issuerKid: setup.activeKid,
    },
  ]);
  await issue(setup, { previousTermsHash: issued.termsHash });
  expect(await clampedEvents()).toHaveLength(1);
});

test("the document never outlives the certificate of its issuer", async () => {
  const setup = await withLicense(harness);
  const certificate = await installCeiling(
    harness,
    setup,
    { features: ["*"], limits: {}, mdl: 400 * SECONDS.day },
    5 * SECONDS.day,
  );
  const issued = await issue(setup);
  expect(claimsOf(issued.bundle).exp).toBe(certificate.exp);
  expect((await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt })).result).toBe("valid");
});

test("src is the verified host of the product, recorded as src_host", async () => {
  const setup = await withLicense(harness);
  const host = await makeProductHost(setup.ctx, { verifiedAt: harness.clock.now() });
  await harness.db
    .update(products)
    .set({ srcUrl: `https://${host.host}` })
    .where(eq(products.id, setup.scope.productId));
  const issued = await issue(setup);
  expect(claimsOf(issued.bundle).src).toBe(`https://${host.host}`);
  const [row] = await harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.jti, issued.jti));
  expect(row?.srcHost).toBe(host.host);
});

test("while signing is paused after a restore, documents and new roots are refused with issuer_unavailable", async () => {
  const setup = await withLicense(harness);
  const bare = await withProduct(harness);
  await markRestored(harness.deps, { backupId: "bkp_paused", createdAt: harness.clock.now().toISOString() });
  try {
    await expect(issue(setup)).rejects.toMatchObject({ code: "issuer_unavailable" });
    const root = await harness.request(bare.owner, "POST", `${bare.path}/root`);
    expect(root.json).toMatchObject({ code: "issuer_unavailable" });
  } finally {
    await harness.db.delete(instanceRestores).where(isNull(instanceRestores.trustReviewedAt));
  }
  expect((await issue(setup)).kid).toBe(setup.activeKid);
});
