import { expect, test } from "bun:test";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { licenseDocuments } from "@marquekey/db/licenses";
import { resellers } from "@marquekey/db/resellers";
import { makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makeProductLimit } from "@marquekey/db/testing/products.factory";
import { revokedIssuers } from "@marquekey/db/trust";
import { parseBundle } from "@marquekey/format/sign";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import {
  activationFixtures,
  licenseKeyHash,
  newInstance,
  newLicenseKey,
} from "../activations/testing/activations.fixtures.ts";
import type { TenantScope, Tx } from "../infra/context.ts";
import { useHarness } from "../infra/testing.ts";
import {
  documentStatus,
  issueLicenseDocument,
  type LicenseRow,
  renewAfterFractionOf,
} from "../licenses/licenses.documents.ts";
import { documentLimits } from "../licenses/licenses.limits.ts";
import { verifyEverywhere, withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { rootSigner, withRoot } from "./testing/trust.fixtures.ts";
import { certifyResellerIssuer, resellerLicense, withReseller } from "./testing/trust.resellers.ts";
import { activeSigner } from "./trust.sign.ts";

const harness = useHarness("trust_resellers");
const fixtures = activationFixtures(harness);

function claimsOf(bundle: string): Record<string, unknown> {
  const [, payload = ""] = parseBundle(bundle, "license+jwt").leaf.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

function issue(license: LicenseRow, jkt: string, previousTermsHash: string | null = null) {
  return harness.db.transaction(async (tx: Tx) =>
    issueLicenseDocument(harness.deps, tx, {
      license,
      activationId: null,
      instanceJkt: jkt,
      channel: "online",
      previousTermsHash,
      renewAfterFraction: await renewAfterFractionOf(tx, license),
    }),
  );
}

function signerFor(scope: TenantScope, resellerId: string | null) {
  return harness.db.transaction((tx: Tx) => activeSigner(harness.deps, tx, scope, resellerId));
}

async function tenantWithIssuer() {
  const setup = await withLicense(harness);
  const root = await rootSigner(harness, setup);
  const tenant = await withReseller(harness, setup.scope);
  const issuer = await certifyResellerIssuer(harness, tenant, { root });
  const license = await resellerLicense(harness, tenant);
  return { setup, root, tenant, issuer, license };
}

test("a license of a tenant reseller is signed by its issuer and verifies with the root of the vendor", async () => {
  const { setup, issuer, license } = await tenantWithIssuer();
  const issued = await issue(license, setup.jkt);
  expect(issued.kid).toBe(issuer.kid);
  expect(claimsOf(issued.bundle)).toMatchObject({
    iss: issuer.kid,
    aud: setup.scope.productId,
    mod: "test",
    sub: license.id,
    limits: { seats: 25 },
  });
  const verified = await verifyEverywhere(harness, setup, { bundle: issued.bundle, jkt: setup.jkt });
  expect(verified).toMatchObject({ result: "valid", limits: { seats: 25 } });
  const [row] = await harness.db.select().from(licenseDocuments).where(eq(licenseDocuments.jti, issued.jti));
  expect(row).toMatchObject({ licenseId: license.id, kid: issuer.kid });
  const vendor = await issue(setup.license, setup.jkt);
  expect(vendor.kid).toBe(setup.activeKid);
  expect(claimsOf(vendor.bundle).iss).toBe(setup.activeKid);
});

test("the issuer of one reseller never signs for the vendor, another reseller, product or mode", async () => {
  const { setup, tenant, issuer } = await tenantWithIssuer();
  expect((await signerFor(setup.scope, null)).kid).toBe(setup.activeKid);
  const signer = await signerFor(setup.scope, tenant.reseller.id);
  expect(signer).toMatchObject({ kid: issuer.kid, resellerId: tenant.reseller.id, scope: setup.scope });
  expect(await signer.key.publicKey()).toBe(issuer.publicKey);
  const other = await withReseller(harness, setup.scope);
  const otherLicense = await resellerLicense(harness, other);
  await expect(issue(otherLicense, setup.jkt)).rejects.toMatchObject({ code: "reseller_certificate_missing" });
  await expect(signerFor(setup.scope, other.reseller.id)).rejects.toMatchObject({
    code: "reseller_certificate_missing",
  });
  const otherProduct = await withRoot(harness);
  await expect(
    signerFor({ ...otherProduct.scope, vendorId: setup.scope.vendorId }, tenant.reseller.id),
  ).rejects.toMatchObject({ code: "reseller_certificate_missing" });
  const live = await withRoot(harness, "live");
  await expect(
    signerFor({ ...setup.scope, productId: live.scope.productId, mode: "live" }, tenant.reseller.id),
  ).rejects.toMatchObject({ code: "reseller_certificate_missing" });
  expect(await signerFor(otherProduct.scope, null)).toMatchObject({ kid: otherProduct.activeKid });
});

test("a retired, revoked, expired, foreign or misbound reseller issuer never signs", async () => {
  const { setup, root, tenant, issuer, license } = await tenantWithIssuer();
  const setStatus = (status: "active" | "retired") =>
    harness.db.update(resellerIssuers).set({ status }).where(eq(resellerIssuers.kid, issuer.kid));
  await setStatus("retired");
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "reseller_certificate_missing" });
  await setStatus("active");
  await harness.db.insert(revokedIssuers).values({
    ...setup.scope,
    rootId: setup.trust.root?.id ?? "",
    kid: issuer.kid,
    revokedAt: harness.clock.now(),
  });
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "issuer_unavailable" });
  await harness.db.delete(revokedIssuers).where(eq(revokedIssuers.kid, issuer.kid));
  expect((await issue(license, setup.jkt)).kid).toBe(issuer.kid);

  const sibling = await withReseller(harness, setup.scope);
  const siblingIssuer = await certifyResellerIssuer(harness, sibling, { root });
  await harness.db
    .update(resellerIssuers)
    .set({ certificate: siblingIssuer.certificate })
    .where(eq(resellerIssuers.kid, issuer.kid));
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "issuer_unavailable" });

  const foreign = await withLicense(harness);
  const foreignTenant = await withReseller(harness, foreign.scope);
  const foreignIssuer = await certifyResellerIssuer(harness, foreignTenant, {
    root: await rootSigner(harness, foreign),
  });
  await harness.db
    .update(resellerIssuers)
    .set({ certificate: foreignIssuer.certificate })
    .where(eq(resellerIssuers.kid, issuer.kid));
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "issuer_unavailable" });
  await harness.db.update(resellerIssuers).set({ status: "retired" }).where(eq(resellerIssuers.kid, issuer.kid));

  const misbound = await certifyResellerIssuer(harness, tenant, { root, aadKid: siblingIssuer.kid });
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "issuer_unavailable" });
  await harness.db.update(resellerIssuers).set({ status: "retired" }).where(eq(resellerIssuers.kid, misbound.kid));

  const brief = await certifyResellerIssuer(harness, tenant, { root, lifetimeSeconds: 2 * SECONDS.day });
  expect((await issue(license, setup.jkt)).kid).toBe(brief.kid);
  harness.clock.advance(3 * SECONDS.day * 1000);
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "issuer_unavailable" });
});

test("a reseller with its own server never signs on the server of the vendor", async () => {
  const { setup, tenant, license } = await tenantWithIssuer();
  await harness.db.update(resellers).set({ topology: "server" }).where(eq(resellers.id, tenant.reseller.id));
  await expect(issue(license, setup.jkt)).rejects.toMatchObject({ code: "reseller_certificate_missing" });
});

test("a suspended or ended tenant reseller keeps signing the licenses it already sold", async () => {
  const { setup, tenant, issuer, license } = await tenantWithIssuer();
  for (const status of ["suspended", "ended"] as const) {
    await harness.db.update(resellers).set({ status }).where(eq(resellers.id, tenant.reseller.id));
    expect((await issue(license, setup.jkt)).kid).toBe(issuer.kid);
  }
});

test("a lower ceiling in a new reseller certificate clamps limits at signing with license.limit_clamped", async () => {
  const { setup, root, tenant, issuer, license } = await tenantWithIssuer();
  const first = await issue(license, setup.jkt);
  expect(claimsOf(first.bundle)).toMatchObject({ limits: { seats: 25 } });
  harness.clock.advance(SECONDS.minute * 1000);
  const lower = await certifyResellerIssuer(harness, tenant, { root, policy: { limits: { seats: 10 } } });
  await harness.db.update(resellerIssuers).set({ status: "retired" }).where(eq(resellerIssuers.kid, issuer.kid));
  const status = await harness.db.transaction(async (tx: Tx) =>
    documentStatus(harness.deps, tx, {
      license,
      current: { jti: first.jti, kid: first.kid, termsHash: first.termsHash, bundle: first.bundle },
      renewAfterFraction: 0.5,
      version: null,
    }),
  );
  expect(status.change).toBe("kid");
  const second = await issue(license, setup.jkt, first.termsHash);
  expect(second.kid).toBe(lower.kid);
  expect(claimsOf(second.bundle)).toMatchObject({ iss: lower.kid, limits: { seats: 10 } });
  const verified = await verifyEverywhere(harness, setup, { bundle: second.bundle, jkt: setup.jkt });
  expect(verified).toMatchObject({ result: "valid", limits: { seats: 10 } });
  const clamped = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.licenseId, license.id), eq(events.action, "license.limit_clamped")));
  expect(clamped.map((event) => event.data)).toEqual([
    {
      licenseId: license.id,
      activationId: null,
      kid: lower.kid,
      clamped: [{ limit: "seats", requested: 25, signed: 10 }],
      resellerId: tenant.reseller.id,
      issuerKid: lower.kid,
    },
  ]);
});

test("plans and licenses of a reseller are checked against its ceiling when created or edited", async () => {
  const setup = await withLicense(harness);
  await makeProductLimit(setup.ctx, { key: "seats" });
  const root = await rootSigner(harness, setup);
  const tenant = await withReseller(harness, setup.scope, {
    ceiling: { features: ["reports"], limits: { seats: 10 }, mac: 3 },
  });
  await certifyResellerIssuer(harness, tenant, {
    root,
    policy: { features: ["reports"], limits: { seats: 8 }, mac: 5 },
  });
  const plan = (body: Record<string, unknown>) =>
    harness.request(tenant.principal, "POST", "/v1/plans", {
      productId: setup.scope.productId,
      slug: `reseller-${crypto.randomUUID().slice(0, 8)}`,
      name: "Reseller plan",
      ...body,
    });
  const refused = await plan({ features: ["reports", "audit"], limits: { seats: 9 }, maxActivations: 4 });
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  const violations = (refused.json as { violations: { kind: string; key: string | null }[] }).violations;
  expect(violations.map((item) => `${item.kind}:${item.key}`).sort()).toEqual([
    "activations:null",
    "feature:audit",
    "limit:seats",
  ]);
  const created = await plan({ features: ["reports"], limits: { seats: 8 }, maxActivations: 3 });
  expect(created.status).toBe(201);
  const planId = (created.json as { id: string }).id;
  const raised = await harness.request(tenant.principal, "PATCH", `/v1/plans/${planId}`, { limits: { seats: 9 } });
  expect(raised.json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  const customer = await resellerLicense(harness, tenant).then((license) => license.customerId);
  const license = (overrides?: Record<string, unknown>) =>
    harness.request(tenant.principal, "POST", "/v1/licenses", {
      planId,
      customerId: customer,
      term: "perpetual",
      ...(overrides === undefined ? {} : { overrides }),
    });
  expect((await license({ limits: { seats: 20 } })).json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  expect((await license({ featuresAdd: ["audit"] })).json).toMatchObject({ code: "reseller_ceiling_exceeded" });
  const fits = await license();
  expect(fits.status).toBe(201);
  const vendorPlan = await harness.request(setup.owner, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "vendor-wide",
    name: "Vendor plan",
    features: ["reports", "audit"],
    limits: { seats: 50 },
    maxActivations: 20,
  });
  expect(vendorPlan.status).toBe(201);
});

async function readyWhileLocked(licenseId: string, tokens: readonly string[], host: string) {
  const other = await harness.sql.reserve();
  try {
    await other`begin`;
    await other`select id from licenses where id = ${licenseId} for update`;
    const pending = tokens.map((token, index) =>
      harness.request(
        null,
        "POST",
        `http://${host}/v1/instance/activate`,
        { request: token },
        { ip: `198.19.7.${index + 1}` },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const waited = new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 3_000));
    const ready = await Promise.race([harness.request(null, "GET", "/readyz"), waited]);
    await other`rollback`;
    const responses = await Promise.all(pending);
    return { ready: ready === "waited" ? ready : ready.status, statuses: responses.map((response) => response.status) };
  } finally {
    other.release();
  }
}

test("activations of a reseller license waiting for its lock hold one connection of the pool", async () => {
  const { setup, tenant, issuer } = await tenantWithIssuer();
  const license = await resellerLicense(harness, tenant, { maxActivations: 30 });
  const licenseKey = newLicenseKey();
  await makeLicenseKey(tenant.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
  const licensed = { ...setup, license, licenseKey };
  const tokens = await Promise.all(
    Array.from({ length: 30 }, async () => (await fixtures.activationRequest(licensed, await newInstance())).token),
  );
  const result = await readyWhileLocked(license.id, tokens, tenant.host);
  expect(result.ready).toBe(200);
  expect(result.statuses.filter((status) => status === 201)).toHaveLength(30);
  const documents = await harness.db
    .select({ kid: licenseDocuments.kid })
    .from(licenseDocuments)
    .where(eq(licenseDocuments.licenseId, license.id));
  expect(documents).toHaveLength(30);
  expect(new Set(documents.map((document) => document.kid))).toEqual(new Set([issuer.kid]));
}, 120_000);

test("after a downgrade the mac of the reseller certificate caps the activations of a plan with a higher maximum", async () => {
  const setup = await withLicense(harness);
  const tenant = await withReseller(harness, setup.scope);
  await certifyResellerIssuer(harness, tenant, { root: await rootSigner(harness, setup), policy: { mac: 1 } });
  const license = await resellerLicense(harness, tenant, { maxActivations: 3 });
  const licenseKey = newLicenseKey();
  await makeLicenseKey(tenant.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
  const licensed = { ...setup, license, licenseKey };
  const activate = async (index: number) =>
    harness.request(
      null,
      "POST",
      `http://${tenant.host}/v1/instance/activate`,
      { request: (await fixtures.activationRequest(licensed, await newInstance())).token },
      { ip: `198.19.8.${index}` },
    );
  expect((await activate(1)).status).toBe(201);
  const second = await activate(2);
  expect([second.status, (second.json as { code: string }).code]).toEqual([409, "instance_limit_reached"]);
});

test("without an active issuer the usage limits of a reseller license keep the ceiling of its last certificate", async () => {
  const setup = await withLicense(harness);
  const tenant = await withReseller(harness, setup.scope);
  const issuer = await certifyResellerIssuer(harness, tenant, {
    root: await rootSigner(harness, setup),
    policy: { limits: { seats: 10 } },
  });
  const license = await resellerLicense(harness, tenant);
  const limitsOf = () => harness.db.transaction((tx: Tx) => documentLimits(harness.deps, tx, license));
  expect(await limitsOf()).toEqual({ seats: 10 });
  await harness.db.update(resellerIssuers).set({ status: "retired" }).where(eq(resellerIssuers.kid, issuer.kid));
  expect(await limitsOf()).toEqual({ seats: 10 });
});
