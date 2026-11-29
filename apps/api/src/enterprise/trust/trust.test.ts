import { afterEach, describe, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { distributionBrandVersions, distributionIssuerCertificates } from "@marquekey/db/enterprise/distribution";
import { resellerIssuerCertificates, resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { resellers } from "@marquekey/db/resellers";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { issuerCertificates, revocationLists, roots } from "@marquekey/db/trust";
import { LICENSE_TYP } from "@marquekey/format/schemas";
import { parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { addDays, numericDate } from "@marquekey/platform/time";
import { newRootKey, rootKidOf, rootSignerOf } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { refreshActivationDocument } from "../../activations/activations.documents.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps, TenantScope, Tx } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { type LicenseSetup, reloadActivation, withLicense } from "../../licenses/testing/licenses.fixtures.ts";
import { activeServerCertificate } from "../../reseller-exchange/reseller-exchange.serve.ts";
import { backupOf, instanceJkt, rootSigner } from "../../trust/testing/trust.fixtures.ts";
import { certifyResellerIssuer, resellerLicense, withReseller } from "../../trust/testing/trust.resellers.ts";
import { reissueFor } from "../../trust/trust.multiroot.ts";
import { renewDueCertificates } from "../../trust/trust.renewal.ts";
import { installResellerCertificate, reissueServerCertificate } from "../../trust/trust.resellers.ts";
import { instanceRevocations } from "../../trust/trust.revocations.ts";
import { type OpenRoot, openRootRow } from "../../trust/trust.service.ts";
import { activeSigner } from "../../trust/trust.sign.ts";
import { recordAdoptionReached } from "./trust.adoption.ts";

const harness = useHarness("trust_rotation");
let marquekeyIssuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(marquekeyIssuers.map((issuer) => issuer.close()));
  marquekeyIssuers = [];
});

interface RootView {
  id: string;
  publicKey: string;
  status: string;
  isCurrent: boolean;
  minVersion: string | null;
}

interface Adoption {
  targetPercent: number;
  roots: {
    rootId: string;
    total: number;
    adopted: number;
    left: number;
    withoutVersion: number;
    percent: number;
    isReached: boolean;
  }[];
}

type Activation = typeof activations.$inferSelect;

const OLD = "1.0.0";
const NEW = "2.0.0";

function rootsPath(setup: LicenseSetup) {
  return `/v1/products/${setup.scope.productId}/roots`;
}

async function addRoot(setup: LicenseSetup, minVersion?: string) {
  const added = await harness.request(setup.owner, "POST", rootsPath(setup), minVersion ? { minVersion } : {});
  expect([added.status, added.text]).toEqual([201, added.text]);
  return added.json as RootView;
}

async function promote(setup: LicenseSetup, rootId: string, body: Record<string, unknown> = { force: true }) {
  return harness.request(setup.owner, "POST", `${rootsPath(setup)}/${rootId}/promote`, body);
}

async function retire(setup: LicenseSetup, rootId: string, body: Record<string, unknown> = { force: true }) {
  return harness.request(setup.owner, "POST", `${rootsPath(setup)}/${rootId}/retire`, body);
}

async function promoted(setup: LicenseSetup) {
  const root = await addRoot(setup, NEW);
  const response = await promote(setup, root.id);
  expect([response.status, response.text]).toEqual([200, response.text]);
  return root;
}

async function activationAt(setup: LicenseSetup, version: string | null) {
  const row = await makeActivation(setup.ctx, { license: setup.license, instanceJkt: await instanceJkt() });
  await harness.db.update(activations).set({ version }).where(eq(activations.id, row.id));
  return reloadActivation(harness, row.id);
}

function refresh(activation: Activation, version?: string) {
  return harness.db.transaction((tx: Tx) =>
    refreshActivationDocument(harness.deps, tx, activation, version === undefined ? {} : { version }),
  );
}

function issuedBy(bundle: string | null) {
  const { certificate } = parseBundle(bundle ?? "", LICENSE_TYP);
  return parseCompactJws(certificate, "issuer+jwt").payload.iss;
}

function verifies(activation: Activation, bundle: string | null, publicKey: string) {
  return verifyBundle(bundle ?? "", {
    product: activation.productId,
    roots: [publicKey],
    instance: activation.instanceJkt,
    now: numericDate(harness.clock.now()),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
}

async function seeActivations(setup: LicenseSetup, versions: readonly (string | null)[]) {
  for (const version of versions) {
    await activationAt(setup, version);
  }
}

async function adoptionOf(setup: LicenseSetup) {
  const response = await harness.request(setup.owner, "GET", `${rootsPath(setup)}/adoption`);
  expect(response.status).toBe(200);
  return response.json as Adoption;
}

async function lockedApp() {
  const marquekey = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(marquekey);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [marquekey.publicKey] };
  return { app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps), deps };
}

async function resellerRow(id: string) {
  const [row] = await harness.db.select().from(resellers).where(eq(resellers.id, id));
  if (!row) {
    throw new Error("the reseller fixture was not inserted");
  }
  return row;
}

describe("limits", () => {
  test("a mode holds at most eight active roots and root_limit_reached names the limit", async () => {
    const setup = await withLicense(harness);
    for (let added = 1; added < 8; added += 1) {
      await addRoot(setup);
    }
    const refused = await harness.request(setup.owner, "POST", rootsPath(setup), {});
    expect(refused).toMatchObject({ status: 409, json: { code: "root_limit_reached" } });
  });

  test("the only active root and the current one cannot retire", async () => {
    const setup = await withLicense(harness);
    const rootId = setup.trust.root?.id ?? "";
    expect(await retire(setup, rootId)).toMatchObject({ status: 409, json: { code: "root_last_active" } });
    await addRoot(setup, NEW);
    expect(await retire(setup, rootId)).toMatchObject({ status: 409, json: { code: "root_last_active" } });
  });

  test("a root that never served retires without asking for adoption", async () => {
    const setup = await withLicense(harness);
    const spare = await addRoot(setup, NEW);
    await seeActivations(setup, [OLD]);
    const retired = await retire(setup, spare.id, {});
    expect(retired).toMatchObject({ status: 200, json: { status: "retired", certificatesUntil: null } });
  });

  test("promoting needs a declared version and another root", async () => {
    const setup = await withLicense(harness);
    const root = await addRoot(setup);
    expect(await promote(setup, root.id)).toMatchObject({ status: 400 });
    expect(await promote(setup, setup.trust.root?.id ?? "")).toMatchObject({ status: 400 });
    const declared = await harness.request(setup.owner, "PATCH", `${rootsPath(setup)}/${root.id}`, {
      minVersion: NEW,
    });
    expect(declared).toMatchObject({ status: 200, json: { minVersion: NEW } });
    expect((await promote(setup, root.id)).status).toBe(200);
  });

  test("the first root of a mode declares no version: every build knows it", async () => {
    const setup = await withLicense(harness);
    const declared = await harness.request(setup.owner, "PATCH", `${rootsPath(setup)}/${setup.trust.root?.id}`, {
      minVersion: NEW,
    });
    expect(declared.status).toBe(400);
  });

  test("another vendor neither sees nor touches the roots of a product", async () => {
    const setup = await withLicense(harness);
    const other = await withLicense(harness);
    const root = await addRoot(setup, NEW);
    expect((await harness.request(other.owner, "GET", rootsPath(setup))).status).toBe(404);
    expect((await harness.request(other.owner, "POST", `${rootsPath(other)}/${root.id}/promote`, {})).status).toBe(404);
  });
});

describe("adoption", () => {
  test("counts activations seen in the window with semver versions", async () => {
    const setup = await withLicense(harness);
    const root = await addRoot(setup, NEW);
    await seeActivations(setup, ["2.0.0", "2.1.0", "10.0.0", "1.9.0", "2.0.0-rc.1", null]);
    const stale = await activationAt(setup, "3.0.0");
    await harness.db
      .update(activations)
      .set({ lastSeenAt: addDays(harness.clock.now(), -31) })
      .where(eq(activations.id, stale.id));
    const { roots: measured } = await adoptionOf(setup);
    expect(measured).toEqual([
      expect.objectContaining({ rootId: root.id, total: 6, adopted: 3, left: 3, withoutVersion: 1, percent: 50 }),
    ]);
  });

  test("a version that is not semver matches the declared prefix", async () => {
    const setup = await withLicense(harness);
    await addRoot(setup, "2026.11");
    await seeActivations(setup, ["2026.11-stable", "2026.10-stable"]);
    const { roots: measured } = await adoptionOf(setup);
    expect(measured[0]).toMatchObject({ total: 2, adopted: 1, percent: 50 });
  });

  test("low adoption stops promoting and retiring until forced", async () => {
    const setup = await withLicense(harness);
    const root = await addRoot(setup, NEW);
    await seeActivations(setup, [OLD, OLD, NEW]);
    expect(await promote(setup, root.id, {})).toMatchObject({ status: 409, json: { code: "root_adoption_low" } });
    expect((await promote(setup, root.id, { force: true })).status).toBe(200);
    const old = setup.trust.root?.id ?? "";
    expect(await retire(setup, old, {})).toMatchObject({ status: 409, json: { code: "root_adoption_low" } });
    expect((await retire(setup, old, { force: true })).status).toBe(200);
  });

  test("root.adoption_reached is recorded once when the target is met", async () => {
    const setup = await withLicense(harness);
    const root = await addRoot(setup, NEW);
    await seeActivations(setup, [NEW]);
    await recordAdoptionReached(harness.deps);
    await recordAdoptionReached(harness.deps);
    const reached = await harness.db
      .select()
      .from(events)
      .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "root.adoption_reached")));
    expect(reached).toHaveLength(1);
    expect(reached[0]?.data).toMatchObject({ rootId: root.id, minVersion: NEW });
  });
});

describe("promotion", () => {
  test("the old and the new build of a vendor each get the certificate they verify", async () => {
    const setup = await withLicense(harness);
    const oldKey = setup.publicKey;
    const before = await activationAt(setup, OLD);
    const after = await activationAt(setup, NEW);
    const root = await promoted(setup);
    const oldBuild = await refresh(before);
    const newBuild = await refresh(after);
    expect(issuedBy(oldBuild.bundle)).toBe(await rootKidOf(oldKey));
    expect(issuedBy(newBuild.bundle)).toBe(await rootKidOf(root.publicKey));
    expect((await verifies(before, oldBuild.bundle, oldKey)).state.result).toBe("valid");
    expect((await verifies(after, newBuild.bundle, root.publicKey)).state.result).toBe("valid");
    const certificates = await harness.db
      .select()
      .from(issuerCertificates)
      .where(eq(issuerCertificates.kid, setup.activeKid));
    expect(new Set(certificates.map((row) => row.rootId))).toEqual(new Set([setup.trust.root?.id ?? "", root.id]));
  });

  test("a build that updates gets a new document on its next refresh, signed under the new root", async () => {
    const setup = await withLicense(harness);
    const activation = await activationAt(setup, OLD);
    await refresh(activation);
    const root = await promoted(setup);
    const stored = await reloadActivation(harness, activation.id);
    expect(await refresh(stored)).toMatchObject({ changed: false });
    const updated = await refresh(stored, NEW);
    expect(updated).toMatchObject({ changed: true, reason: "kid" });
    expect((await verifies(stored, updated.bundle, root.publicKey)).state.result).toBe("valid");
  });

  test("an old and a new build of the same tenant reseller each get the certificate they verify", async () => {
    const setup = await withLicense(harness);
    const tenant = await withReseller(harness, setup.scope);
    const issuer = await certifyResellerIssuer(harness, tenant, { root: await rootSigner(harness, setup) });
    const license = await resellerLicense(harness, tenant);
    const resellerSetup = { ...setup, license };
    const before = await activationAt({ ...resellerSetup, ctx: tenant.ctx }, OLD);
    const after = await activationAt({ ...resellerSetup, ctx: tenant.ctx }, NEW);
    const root = await promoted(setup);
    const oldBuild = await refresh(before);
    const newBuild = await refresh(after);
    expect((await verifies(before, oldBuild.bundle, setup.publicKey)).state.result).toBe("valid");
    expect((await verifies(after, newBuild.bundle, root.publicKey)).state.result).toBe("valid");
    const [row] = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
    expect(parseCompactJws(row?.certificate ?? "", "issuer+jwt").payload.iss).toBe(await rootKidOf(root.publicKey));
    const sides = await harness.db
      .select()
      .from(resellerIssuerCertificates)
      .where(eq(resellerIssuerCertificates.kid, issuer.kid));
    expect(sides.map((side) => side.rootId)).toEqual([setup.trust.root?.id ?? ""]);
  });

  test("a distribution issuer gets its second certificate and a reseller with its own server both", async () => {
    const setup = await withLicense(harness);
    const created = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
      productId: setup.scope.productId,
    });
    const { kid } = created.json as { kid: string };
    const server = await withReseller(harness, setup.scope, { topology: "server" });
    await certifyResellerIssuer(harness, server, { root: await rootSigner(harness, setup) });
    const root = await promoted(setup);
    const sides = await harness.db
      .select()
      .from(distributionIssuerCertificates)
      .where(eq(distributionIssuerCertificates.kid, kid));
    expect(sides.map((side) => side.rootId)).toEqual([setup.trust.root?.id ?? ""]);
    const exchanged = await activeServerCertificate(harness.db, await resellerRow(server.reseller.id));
    expect(exchanged.certificates.map((row) => row.minVersion)).toEqual([NEW, null]);
    expect(exchanged.certificates[0]?.rootKid).toBe(await rootKidOf(root.publicKey));
  });

  test("a plan change of a reseller with its own server re-signs the certificate of every active root", async () => {
    const setup = await withLicense(harness);
    const server = await withReseller(harness, setup.scope, { topology: "server" });
    const issuer = await certifyResellerIssuer(harness, server, { root: await rootSigner(harness, setup) });
    await promoted(setup);
    const [row] = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
    if (!row?.certificate) {
      throw new Error("the reseller issuer has no certificate");
    }
    const claims = parseCompactJws(row.certificate, "issuer+jwt").payload;
    const policy = {
      features: claims.features as string[],
      limits: { ...(claims.limits as Record<string, number>), seats: 1 },
      mdl: Number(claims.mdl),
      mac: 1,
    };
    await harness.db.transaction((tx: Tx) => reissueServerCertificate(harness.deps, tx, setup.scope, { row, policy }));
    const sides = await harness.db
      .select()
      .from(resellerIssuerCertificates)
      .where(eq(resellerIssuerCertificates.kid, issuer.kid));
    expect(sides.map((side) => side.rootId)).toEqual([setup.trust.root?.id ?? ""]);
    const side = parseCompactJws(sides[0]?.token ?? "", "issuer+jwt").payload;
    expect([side.mac, (side.limits as Record<string, number>).seats]).toEqual([1, 1]);
  });

  test("a refresh compares the terms with the certificate that would sign them, so an unchanged one is not signed again", async () => {
    const setup = await withLicense(harness);
    const tenant = await withReseller(harness, setup.scope);
    const issuer = await certifyResellerIssuer(harness, tenant, { root: await rootSigner(harness, setup) });
    const license = await resellerLicense(harness, tenant);
    const activation = await activationAt({ ...setup, license, ctx: tenant.ctx }, NEW);
    await promoted(setup);
    await harness.db
      .update(resellerIssuers)
      .set({ nbf: addDays(harness.clock.now(), -2), exp: addDays(harness.clock.now(), -1) })
      .where(eq(resellerIssuers.kid, issuer.kid));
    const first = await refresh(await reloadActivation(harness, activation.id), NEW);
    expect(first.changed).toBe(true);
    expect(issuedBy(first.bundle)).toBe(await rootKidOf(setup.publicKey));
    const second = await refresh(await reloadActivation(harness, activation.id), NEW);
    expect(second.changed).toBe(false);
  });

  test("a reseller certificate signed by another active root installs as the side of that root", async () => {
    const setup = await withLicense(harness);
    const tenant = await withReseller(harness, setup.scope);
    const issuer = await certifyResellerIssuer(harness, tenant, { root: await rootSigner(harness, setup) });
    const other = await addRoot(setup, NEW);
    const [otherRow] = await harness.db.select().from(roots).where(eq(roots.id, other.id));
    if (!otherRow || !issuer.certificate) {
      throw new Error("the root or the reseller certificate fixture is missing");
    }
    const principal = issuer.certificate;
    await harness.db.transaction(async (tx: Tx) => {
      const opened = await openRootRow(harness.deps, tx, setup.scope, otherRow);
      const signed = await reissueFor(opened, setup.scope, principal, harness.clock.now());
      const [row] = await tx.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
      if (!row) {
        throw new Error("the reseller issuer is missing");
      }
      await installResellerCertificate(harness.deps, tx, setup.scope, { row, token: signed.token });
    });
    const sides = await harness.db
      .select()
      .from(resellerIssuerCertificates)
      .where(eq(resellerIssuerCertificates.kid, issuer.kid));
    expect(sides.map((side) => side.rootId)).toEqual([other.id]);
    const [after] = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
    expect([after?.certificate, after?.status]).toEqual([principal, "active"]);
  });

  test("a refresh with an expired certificate of the vendor issuer on the preferred root is not signed again", async () => {
    const setup = await withLicense(harness);
    const activation = await activationAt(setup, NEW);
    const root = await promoted(setup);
    await harness.db
      .update(issuerCertificates)
      .set({ nbf: addDays(harness.clock.now(), -2), exp: addDays(harness.clock.now(), -1) })
      .where(eq(issuerCertificates.rootId, root.id));
    const first = await refresh(await reloadActivation(harness, activation.id), NEW);
    expect(first.changed).toBe(true);
    expect(issuedBy(first.bundle)).toBe(await rootKidOf(setup.publicKey));
    const second = await refresh(await reloadActivation(harness, activation.id), NEW);
    expect(second.changed).toBe(false);
  });

  test("a new issuer in the middle of a rotation is certified by both roots", async () => {
    const setup = await withLicense(harness);
    const root = await promoted(setup);
    const rotated = await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`);
    expect(rotated.status).toBeLessThan(300);
    const { issuer } = rotated.json as { issuer: { kid: string } };
    const certificates = await harness.db
      .select()
      .from(issuerCertificates)
      .where(eq(issuerCertificates.kid, issuer.kid));
    expect(new Set(certificates.map((row) => row.rootId))).toEqual(new Set([setup.trust.root?.id ?? "", root.id]));
    const before = await activationAt(setup, OLD);
    const after = await activationAt(setup, NEW);
    expect((await verifies(before, (await refresh(before)).bundle, setup.publicKey)).state.result).toBe("valid");
    expect((await verifies(after, (await refresh(after)).bundle, root.publicKey)).state.result).toBe("valid");
  });

  test("the renewal keeps the certificate of the old root alive during a long rotation", async () => {
    const setup = await withLicense(harness);
    await promoted(setup);
    harness.clock.advance(320 * 86_400_000);
    await renewDueCertificates(harness.deps);
    const before = await activationAt(setup, OLD);
    harness.clock.advance(60 * 86_400_000);
    const refreshed = await refresh(before);
    expect((await verifies(before, refreshed.bundle, setup.publicKey)).state.result).toBe("valid");
  });

  test("a document without an activation keeps the widest reach while a rotation runs", async () => {
    const setup = await withLicense(harness);
    await promoted(setup);
    const signer = await harness.db.transaction((tx: Tx) => activeSigner(harness.deps, tx, setup.scope, null));
    expect(signer.rootId).toBe(setup.trust.root?.id ?? "");
  });

  test("the snippet carries both keys", async () => {
    const setup = await withLicense(harness);
    const root = await addRoot(setup, NEW);
    const snippet = await harness.request(
      setup.owner,
      "GET",
      `/v1/onboarding/snippet?product=${setup.scope.productId}`,
    );
    expect(snippet.status).toBe(200);
    const { code } = snippet.json as { code: string };
    expect(code.indexOf(setup.publicKey)).toBeLessThan(code.indexOf(root.publicKey));
    expect(code.indexOf(setup.publicKey)).toBeGreaterThan(-1);
    expect(code).toContain(`publicKey: ["${setup.publicKey}", "${root.publicKey}"]`);
    const go = await harness.request(
      setup.owner,
      "GET",
      `/v1/onboarding/snippet?product=${setup.scope.productId}&lang=go&kind=cli`,
    );
    expect((go.json as { code: string }).code).toContain(
      `PublicKeys: []string{"${setup.publicKey}", "${root.publicKey}"}`,
    );
  });
});

describe("retirement", () => {
  test("an old build keeps its document, is never handed an unknown root and a new activation is refused", async () => {
    const setup = await withLicense(harness);
    const old = await activationAt(setup, OLD);
    await refresh(old);
    const stored = await reloadActivation(harness, old.id);
    const root = await promoted(setup);
    expect((await retire(setup, setup.trust.root?.id ?? "")).status).toBe(200);
    const kept = await refresh(stored);
    expect(kept).toMatchObject({ changed: false, bundle: stored.bundle });
    const fresh = await activationAt(setup, OLD);
    await expect(refresh(fresh)).rejects.toMatchObject({ code: "issuer_unavailable" });
    const updated = await refresh(stored, NEW);
    expect((await verifies(stored, updated.bundle, root.publicKey)).state.result).toBe("valid");
  });

  test("a retired root stops signing certificates and the list warns of brands to sign again", async () => {
    const setup = await withLicense(harness);
    const issuer = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
      productId: setup.scope.productId,
    });
    expect(issuer.status).toBe(201);
    const oldId = setup.trust.root?.id ?? "";
    const schema = await harness.request(setup.owner, "POST", "/v1/distribution/schemas", {
      productId: setup.scope.productId,
      schema: { type: "object" },
    });
    expect(schema.status).toBe(201);
    const brand = await harness.request(setup.owner, "POST", "/v1/distribution/brands", {
      productId: setup.scope.productId,
      name: "Acme",
      brand: {},
    });
    const brandId = (brand.json as { id: string }).id;
    expect((await harness.request(setup.owner, "POST", `/v1/distribution/brands/${brandId}/sign`, {})).status).toBe(
      200,
    );
    harness.clock.advance(60_000);
    await promoted(setup);
    const listed = await harness.request(setup.owner, "GET", rootsPath(setup));
    expect(listed.json).toMatchObject({ brandsToResign: 1 });
    const retired = await retire(setup, oldId);
    expect(retired.json).toMatchObject({ brandsToResign: 1 });
    harness.clock.advance(60_000);
    await harness.request(setup.owner, "POST", `/v1/distribution/brands/${brandId}/sign`, {});
    expect((await harness.request(setup.owner, "GET", rootsPath(setup))).json).toMatchObject({ brandsToResign: 0 });
    const [version] = await harness.db
      .select()
      .from(distributionBrandVersions)
      .where(eq(distributionBrandVersions.distributionBrandId, brandId));
    expect(version?.signedAt).not.toBeNull();
  });
});

describe("revocation with several roots", () => {
  async function listsOf(setup: LicenseSetup) {
    return instanceRevocations(harness.deps, new URL(harness.deps.config.MARQUEKEY_PUBLIC_URL).hostname, {
      aud: setup.scope.productId,
      mod: "test",
    });
  }

  test("revoking signs one list per active root and per retired root with live certificates", async () => {
    const setup = await withLicense(harness);
    const root = await promoted(setup);
    const old = setup.trust.root?.id ?? "";
    const rotated = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
    expect(rotated.status).toBe(200);
    const signed = await harness.db
      .select()
      .from(revocationLists)
      .where(eq(revocationLists.productId, setup.scope.productId));
    expect(new Set(signed.map((row) => row.rootId))).toEqual(new Set([old, root.id]));
    expect((await listsOf(setup)).tokens).toHaveLength(2);
    expect((await retire(setup, old)).status).toBe(200);
    expect((await listsOf(setup)).tokens).toHaveLength(2);
    const second = await harness.db.select().from(issuerCertificates).where(eq(issuerCertificates.rootId, old));
    harness.clock.set(addDays(second[0]?.exp ?? harness.clock.now(), 400));
    expect((await listsOf(setup)).tokens).toHaveLength(1);
  });
});

describe("chain mode", () => {
  async function inChain() {
    const setup = await withLicense(harness);
    const backup = await backupOf(harness, setup);
    const moved = await harness.request(setup.owner, "POST", `${setup.path}/root/chain`, { file: backup.file });
    expect(moved.status).toBe(200);
    return setup;
  }

  test("a root of the root app promotes with the certificates it signed", async () => {
    const setup = await inChain();
    const key = await newRootKey("test");
    expect((await harness.request(setup.owner, "POST", rootsPath(setup), {})).status).toBe(400);
    const added = await harness.request(setup.owner, "POST", rootsPath(setup), {
      publicKey: key.publicKey,
      minVersion: NEW,
    });
    expect([added.status, added.text]).toEqual([201, added.text]);
    const root = added.json as RootView;
    expect(await promote(setup, root.id)).toMatchObject({ status: 409, json: { code: "certificate_missing" } });
    const [current] = await harness.db
      .select()
      .from(issuerCertificates)
      .where(eq(issuerCertificates.kid, setup.activeKid));
    const signer = await rootSignerOf(key);
    const opened = { row: root, signer, privateKey: key.privateKey } as unknown as OpenRoot;
    const foreign = await rootSignerOf(await newRootKey("test"));
    const wrong = await reissueFor(
      { ...opened, signer: foreign },
      setup.scope,
      current?.token ?? "",
      harness.clock.now(),
    );
    const refused = await promote(setup, root.id, {
      force: true,
      certificates: [{ kid: setup.activeKid, certificate: wrong.token }],
    });
    expect(refused).toMatchObject({ status: 422, json: { code: "invalid_certificate" } });
    const signed = await reissueFor(opened, setup.scope, current?.token ?? "", harness.clock.now());
    const done = await promote(setup, root.id, {
      force: true,
      certificates: [{ kid: setup.activeKid, certificate: signed.token }],
    });
    expect([done.status, done.text]).toEqual([200, done.text]);
    expect(done.json).toMatchObject({ isCurrent: true });
  });
});

describe("without trust.rotation", () => {
  test("administration closes, adoption stays and nobody receives an unknown root in the middle of a rotation", async () => {
    const setup = await withLicense(harness);
    const before = await activationAt(setup, OLD);
    const after = await activationAt(setup, NEW);
    const root = await promoted(setup);
    const { app, deps } = await lockedApp();
    const writes: [string, string, unknown][] = [
      ["POST", rootsPath(setup), {}],
      ["PATCH", `${rootsPath(setup)}/${root.id}`, { minVersion: "3.0.0" }],
      ["POST", `${rootsPath(setup)}/${root.id}/promote`, {}],
      ["POST", `${rootsPath(setup)}/${setup.trust.root?.id}/retire`, {}],
    ];
    for (const [method, path, body] of writes) {
      const refused = await app.request(setup.owner, method, path, body);
      expect(refused).toMatchObject({
        status: 403,
        json: { code: "feature_not_licensed", capability: "trust.rotation" },
      });
    }
    expect((await app.request(setup.owner, "GET", rootsPath(setup))).status).toBe(200);
    expect((await app.request(setup.owner, "GET", `${rootsPath(setup)}/adoption`)).status).toBe(200);
    const oldBuild = await deps.db.transaction((tx: Tx) => refreshActivationDocument(deps, tx, before));
    const newBuild = await deps.db.transaction((tx: Tx) => refreshActivationDocument(deps, tx, after));
    expect((await verifies(before, oldBuild.bundle, setup.publicKey)).state.result).toBe("valid");
    expect((await verifies(after, newBuild.bundle, root.publicKey)).state.result).toBe("valid");
    const revoked = await app.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
    expect(revoked.status).toBe(200);
    const lists = await harness.db
      .select()
      .from(revocationLists)
      .where(eq(revocationLists.productId, (setup.scope as TenantScope).productId));
    expect(new Set(lists.map((row) => row.rootId)).size).toBe(2);
  });
});
