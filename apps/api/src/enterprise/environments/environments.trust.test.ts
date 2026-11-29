import { expect, test } from "bun:test";
import { productModes } from "@marquekey/db/products";
import { issuerKeys, revocationLists, roots } from "@marquekey/db/trust";
import { verifyBundle, verifyRevocationList } from "@marquekey/format/verify";
import type { RootFile } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { runConcurrently, type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { bundleFor, type Change, type IssuerView, nowSeconds, type Trust } from "../../trust/testing/trust.fixtures.ts";
import { currentRevocation } from "../../trust/trust.revocations.ts";

const harness = useHarness("environments_trust");
const STAGING = "e_staging" as const;

let counter = 0;

interface Created {
  mode: string;
  publicKey: string;
}

async function productOf(owner: TestPrincipal) {
  counter += 1;
  const product = await harness.request(owner, "POST", "/v1/products", {
    slug: `trust-${counter}`,
    name: "Environment trust",
  });
  expect(product.status).toBe(201);
  return (product.json as { id: string }).id;
}

async function open(owner: TestPrincipal, productId: string, slug = "staging") {
  const created = await harness.request(owner, "POST", "/v1/environments", {
    productId,
    slug,
    name: slug,
    color: "#7c3aed",
  });
  expect(created.status).toBe(201);
  return created.json as Created;
}

const pathOf = (productId: string, mode: string) => `/v1/products/${productId}/modes/${mode}`;

async function kidOf(principal: TestPrincipal, productId: string, mode: string) {
  const trust = await harness.request(principal, "GET", `${pathOf(productId, mode)}/root`);
  expect(trust.status).toBe(200);
  return (trust.json as Trust).activeKid ?? "";
}

async function backupOf(principal: TestPrincipal, productId: string, mode: string) {
  const response = await harness.request(principal, "POST", `${pathOf(productId, mode)}/root/backup`);
  expect(response.status).toBe(200);
  return response.json as { fileName: string; file: RootFile };
}

async function setup() {
  const owner = harness.principal({ mode: "test" });
  const productId = await productOf(owner);
  const environment = await open(owner, productId);
  const inStaging: TestPrincipal = { ...owner, mode: STAGING };
  const inLive: TestPrincipal = { ...owner, mode: "live" };
  const created = await harness.request(inLive, "POST", `${pathOf(productId, "live")}/root`);
  expect(created.status).toBe(201);
  return {
    owner,
    inStaging,
    inLive,
    productId,
    publicKey: environment.publicKey,
    path: pathOf(productId, STAGING),
    scope: { vendorId: owner.vendorId, productId, mode: STAGING },
    testKey: (await backupOf(owner, productId, "test")).file.publicKey,
  };
}

async function stateOf(productId: string, mode: string) {
  const [row] = await harness.db
    .select()
    .from(productModes)
    .where(and(eq(productModes.productId, productId), eq(productModes.mode, mode)));
  const keys = await harness.db
    .select({ kid: issuerKeys.kid, status: issuerKeys.status })
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, productId), eq(issuerKeys.mode, mode)));
  const lists = await harness.db
    .select({ seq: revocationLists.seq })
    .from(revocationLists)
    .where(and(eq(revocationLists.productId, productId), eq(revocationLists.mode, mode)));
  return { rootId: row?.rootId, activeKid: row?.activeIssuerKid, keys, lists };
}

function writesOf(path: string, kid: string, file: RootFile) {
  return [
    ["POST", `${path}/root`, undefined],
    ["POST", `${path}/root/import`, { file }],
    ["POST", `${path}/root/compromised`, undefined],
    ["POST", `${path}/issuers/rotate`, undefined],
    ["POST", `${path}/revocations`, { revocation: "x.y.z" }],
    ["POST", `/v1/issuers/${kid}/renew`, undefined],
    ["POST", `/v1/issuers/${kid}/revoke`, undefined],
    ["POST", `/v1/issuers/${kid}/certificate`, { certificate: "x.y.z" }],
  ] as const;
}

test("rotating in an environment changes only its issuer and new documents verify with its root", async () => {
  const context = await setup();
  const { inStaging, inLive, owner, productId, path, scope, publicKey, testKey } = context;
  const before = await stateOf(productId, STAGING);
  const testBefore = await stateOf(productId, "test");
  const liveBefore = await stateOf(productId, "live");
  harness.clock.advance(1000);
  const rotated = await harness.request(inStaging, "POST", `${path}/issuers/rotate`);
  expect(rotated.status).toBe(200);
  const change = rotated.json as Change;
  expect(change).toMatchObject({ issuer: { status: "active", productId }, request: null });
  expect(change.issuer.kid).not.toBe(before.activeKid);
  const listed = await harness.request(inStaging, "GET", `${path}/issuers`);
  expect((listed.json as { data: IssuerView[] }).data.map((key) => [key.kid, key.status])).toEqual([
    [change.issuer.kid, "active"],
    [before.activeKid ?? "", "retired"],
  ]);
  const trust = await harness.request(inStaging, "GET", `${path}/root`);
  expect(trust.json).toMatchObject({ mode: STAGING, trustMode: "simple", activeKid: change.issuer.kid });
  expect(await stateOf(productId, "test")).toEqual(testBefore);
  expect(await stateOf(productId, "live")).toEqual(liveBefore);
  const signed = await bundleFor(harness, scope);
  expect(signed.kid).toBe(change.issuer.kid);
  const options = { product: productId, instance: signed.jkt, now: nowSeconds(harness) };
  const verified = await verifyBundle(signed.bundle, { ...options, roots: [publicKey] });
  expect(verified.state).toEqual({ result: "valid" });
  expect(verified.license.mod).toBe("test");
  await expect(verifyBundle(signed.bundle, { ...options, roots: [testKey] })).rejects.toThrow();
  expect((await harness.request(owner, "GET", `${pathOf(productId, "test")}/issuers`)).status).toBe(200);
  expect((await harness.request(inLive, "GET", `${pathOf(productId, "live")}/issuers`)).status).toBe(200);
});

test("a revocation published in an environment reaches only the instances of its root and stays out of the test list", async () => {
  const { inStaging, productId, path, scope, publicKey, testKey } = await setup();
  const old = await bundleFor(harness, scope);
  const testScope = { ...scope, mode: "test" as const };
  const inTest = await bundleFor(harness, testScope);
  const kid = await kidOf(inStaging, productId, STAGING);
  const revoked = await harness.request(inStaging, "POST", `/v1/issuers/${kid}/revoke`);
  expect(revoked.json).toMatchObject({ revokedKid: kid, seq: nowSeconds(harness), revocationPending: false });
  expect((await harness.request(inStaging, "GET", `${path}/root`)).json).toMatchObject({
    revocationSeq: nowSeconds(harness),
  });
  const list = (await currentRevocation(harness.db, scope)) ?? "";
  expect((await stateOf(productId, "test")).lists).toEqual([]);
  expect(await currentRevocation(harness.db, testScope)).toBeNull();
  const now = nowSeconds(harness);
  const own = await verifyRevocationList(list, { product: productId, roots: [publicKey], mod: "test" });
  expect(own.revoked).toEqual([kid]);
  const other = await verifyRevocationList(list, { product: productId, roots: [testKey], mod: "test" });
  expect(other).toMatchObject({ revoked: [], revocations: {}, warnings: ["revocation_ignored"] });
  expect(
    await verifyBundle(`${old.bundle}~${list}`, { product: productId, roots: [publicKey], instance: old.jkt, now }),
  ).toMatchObject({ state: { result: "expired", reason: "issuer_revoked" } });
  expect(
    (await verifyBundle(inTest.bundle, { product: productId, roots: [testKey], instance: inTest.jkt, now })).state,
  ).toEqual({ result: "valid" });
  const served = await harness.request(null, "GET", `/v1/instance/revocations?aud=${productId}&mod=test`);
  expect(served.status).toBe(204);
  const live = await harness.request(null, "GET", `/v1/instance/revocations?aud=${productId}&mod=live`);
  expect(live.status).toBe(204);
  const fresh = await bundleFor(harness, scope);
  expect(
    (await verifyBundle(fresh.bundle, { product: productId, roots: [publicKey], instance: fresh.jkt, now })).state,
  ).toEqual({ result: "valid" });
});

test("a credential reaches only the trust of its own mode", async () => {
  const { owner, inStaging, inLive, productId, path } = await setup();
  const testPath = pathOf(productId, "test");
  const livePath = pathOf(productId, "live");
  const stagingKid = await kidOf(inStaging, productId, STAGING);
  const testKid = await kidOf(owner, productId, "test");
  const liveKid = await kidOf(inLive, productId, "live");
  const { file } = await backupOf(inStaging, productId, STAGING);
  const reads = (target: string) => [`${target}/root`, `${target}/issuers`];
  for (const [principal, target] of [
    [owner, path],
    [inLive, path],
    [inStaging, testPath],
    [inStaging, livePath],
  ] as const) {
    for (const route of reads(target)) {
      const response = await harness.request(principal, "GET", route);
      expect(response.json).toMatchObject({ code: "mode_mismatch" });
    }
    for (const [method, route, body] of writesOf(target, "", file)) {
      if (route.startsWith(target)) {
        const response = await harness.request(principal, method, route, body);
        expect(response.json).toMatchObject({ code: "mode_mismatch" });
      }
    }
    const backup = await harness.request(principal, "POST", `${target}/root/backup`);
    expect(backup.json).toMatchObject({ code: "mode_mismatch" });
  }
  for (const [principal, kid] of [
    [owner, stagingKid],
    [inLive, stagingKid],
    [inStaging, testKid],
    [inStaging, liveKid],
  ] as const) {
    for (const action of ["renew", "revoke"]) {
      expect((await harness.request(principal, "POST", `/v1/issuers/${kid}/${action}`)).status).toBe(404);
    }
    const certificate = await harness.request(principal, "POST", `/v1/issuers/${kid}/certificate`, {
      certificate: "x.y.z",
    });
    expect(certificate.status).toBe(404);
  }
  expect(await kidOf(owner, productId, "test")).toBe(testKid);
  expect(await kidOf(inLive, productId, "live")).toBe(liveKid);
});

test("the trust of an environment is out of reach of other vendors, products and environments", async () => {
  const { owner, inStaging, productId, path } = await setup();
  const kid = await kidOf(inStaging, productId, STAGING);
  const { file } = await backupOf(inStaging, productId, STAGING);
  const strangerOwner = harness.principal({ mode: "test" });
  const strangerProduct = await productOf(strangerOwner);
  await open(strangerOwner, strangerProduct);
  const stranger: TestPrincipal = { ...strangerOwner, mode: STAGING };
  const strangerKid = await kidOf(stranger, strangerProduct, STAGING);
  expect((await harness.request(stranger, "GET", `${path}/root`)).status).toBe(404);
  expect((await harness.request(stranger, "GET", `${path}/issuers`)).status).toBe(404);
  for (const [method, route, body] of writesOf(path, kid, file)) {
    expect((await harness.request(stranger, method, route, body)).status).toBe(404);
  }
  expect((await harness.request(inStaging, "POST", `/v1/issuers/${strangerKid}/renew`)).status).toBe(404);
  const backup = await harness.request(stranger, "POST", `${path}/root/backup`);
  expect(backup.status).toBe(404);
  const noEnvironment = await harness.request(harness.principal({ mode: STAGING }), "GET", `${path}/root`);
  expect(noEnvironment.status).toBe(400);
  const sibling = await productOf(owner);
  expect((await harness.request(inStaging, "GET", `${pathOf(sibling, STAGING)}/issuers`)).status).toBe(404);
  await open(owner, productId, "qa");
  const inQa: TestPrincipal = { ...owner, mode: "e_qa" };
  expect((await harness.request(inQa, "POST", `${path}/issuers/rotate`)).json).toMatchObject({
    code: "mode_mismatch",
  });
  expect((await harness.request(inQa, "POST", `/v1/issuers/${kid}/revoke`)).status).toBe(404);
});

test("an environment keeps its root on the server: it cannot move to the root app", async () => {
  const { inStaging, productId, path } = await setup();
  const { file } = await backupOf(inStaging, productId, STAGING);
  const moved = await harness.request(inStaging, "POST", `${path}/root/chain`, { file });
  expect(moved.status).toBe(400);
  expect(moved.json).toMatchObject({ code: "invalid_request" });
  const uploaded = await harness.request(inStaging, "POST", `${path}/revocations`, { revocation: "x.y.z" });
  expect(uploaded.status).toBe(400);
  expect(uploaded.json).toMatchObject({ code: "invalid_request" });
  expect((await harness.request(inStaging, "GET", `${path}/root`)).json).toMatchObject({ trustMode: "simple" });
});

test("the backup of an environment restores that environment and no other mode", async () => {
  const { owner, inStaging, productId, path, publicKey } = await setup();
  const kid = await kidOf(inStaging, productId, STAGING);
  await harness.request(inStaging, "POST", `/v1/issuers/${kid}/revoke`);
  const backup = await backupOf(inStaging, productId, STAGING);
  expect(backup.fileName).toEndWith(`-${STAGING}-root.mkroot`);
  expect(backup.file).toMatchObject({ mode: "test", product: productId, publicKey });
  expect(backup.file.revocation).not.toBeNull();
  const restored = await harness.request(inStaging, "POST", `${path}/root/import`, { file: backup.file });
  expect(restored.status).toBe(200);
  expect(restored.json).toMatchObject({ mode: STAGING, root: { publicKey } });
  const testFile = (await backupOf(owner, productId, "test")).file;
  await open(owner, productId, "qa");
  const inQa: TestPrincipal = { ...owner, mode: "e_qa" };
  for (const [principal, target, file] of [
    [inStaging, path, testFile],
    [owner, pathOf(productId, "test"), backup.file],
    [inQa, pathOf(productId, "e_qa"), backup.file],
  ] as const) {
    const refused = await harness.request(principal, "POST", `${target}/root/import`, { file });
    expect(refused.status).toBe(422);
    expect(refused.json).toMatchObject({ code: "invalid_root_file" });
  }
  const otherProduct = await productOf(owner);
  await open(owner, otherProduct);
  const foreign = await harness.request(inStaging, "POST", `${pathOf(otherProduct, STAGING)}/root/import`, {
    file: backup.file,
  });
  expect(foreign.status).toBe(422);
  const live = await backupOf({ ...owner, mode: "live" }, productId, "live");
  const wrongType = await harness.request(inStaging, "POST", `${path}/root/import`, { file: live.file });
  expect(wrongType.status).toBe(422);
});

test("a compromised root of an environment never comes back and a new root takes over", async () => {
  const { inStaging, owner, productId, path, publicKey } = await setup();
  const { file } = await backupOf(inStaging, productId, STAGING);
  const testBefore = await stateOf(productId, "test");
  const marked = await harness.request(inStaging, "POST", `${path}/root/compromised`);
  expect(marked.status).toBe(200);
  expect(marked.json).toMatchObject({ mode: STAGING, root: null, activeKid: null });
  expect((await harness.request(inStaging, "POST", `${path}/issuers/rotate`)).json).toMatchObject({
    code: "root_required",
  });
  const again = await harness.request(inStaging, "POST", `${path}/root/import`, { file });
  expect(again.status).toBe(422);
  const created = await harness.request(inStaging, "POST", `${path}/root`);
  expect(created.status).toBe(201);
  const trust = created.json as Trust;
  expect(trust.root?.publicKey).toStartWith("mk_pub_test_");
  expect(trust.root?.publicKey).not.toBe(publicKey);
  expect(await stateOf(productId, "test")).toEqual(testBefore);
  expect(await kidOf(owner, productId, "test")).toBe(testBefore.activeKid ?? "");
});

test("an archived environment refuses every trust write, keeps reads and the backup, and stays without issuer", async () => {
  const { owner, inStaging, productId, path } = await setup();
  const kid = await kidOf(inStaging, productId, STAGING);
  const { file } = await backupOf(inStaging, productId, STAGING);
  const otherProduct = await productOf(owner);
  await open(owner, otherProduct);
  const archived = await harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId });
  expect(archived.status).toBe(200);
  const before = await stateOf(productId, STAGING);
  expect(before.activeKid).toBeNull();
  for (const [method, route, body] of writesOf(path, kid, file)) {
    const response = await harness.request(inStaging, method, route, body);
    expect(response.status).toBe(409);
    expect(response.json).toMatchObject({ code: "environment_archived" });
  }
  expect(await stateOf(productId, STAGING)).toEqual(before);
  expect((await harness.request(inStaging, "GET", `${path}/root`)).status).toBe(200);
  expect((await harness.request(inStaging, "GET", `${path}/issuers`)).status).toBe(200);
  await backupOf(inStaging, productId, STAGING);
  const sameSlug = await harness.request(inStaging, "POST", `${pathOf(otherProduct, STAGING)}/issuers/rotate`);
  expect(sameSlug.status).toBe(200);
});

test("archiving against a rotation in flight leaves the environment without an active issuer", async () => {
  const { inStaging, productId, path } = await setup();
  const results = await runConcurrently(2, (index) =>
    index === 0
      ? harness.request(inStaging, "POST", `${path}/issuers/rotate`)
      : harness.request(inStaging, "POST", "/v1/environments/staging/archive", { productId }),
  );
  for (const result of results) {
    expect(result.status).toBe("fulfilled");
  }
  expect((await stateOf(productId, STAGING)).activeKid).toBeNull();
});

test("without the capability the trust of an environment is read only and test keeps working", async () => {
  const { owner, inStaging, productId, path } = await setup();
  const kid = await kidOf(inStaging, productId, STAGING);
  const { file } = await backupOf(inStaging, productId, STAGING);
  const before = await stateOf(productId, STAGING);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  try {
    for (const [method, route, body] of writesOf(path, kid, file)) {
      const response = await app.request(inStaging, method, route, body);
      expect(response.status).toBe(403);
      expect(response.json).toMatchObject({ code: "feature_not_licensed", capability: "products.environments" });
    }
    expect((await app.request(inStaging, "GET", `${path}/root`)).status).toBe(200);
    expect((await app.request(inStaging, "GET", `${path}/issuers`)).status).toBe(200);
    expect((await app.request(inStaging, "POST", `${path}/root/backup`)).status).toBe(200);
    expect((await app.request(owner, "POST", `${pathOf(productId, "test")}/issuers/rotate`)).status).toBe(200);
    expect(await stateOf(productId, STAGING)).toEqual(before);
    const [row] = await harness.db
      .select()
      .from(roots)
      .where(and(eq(roots.productId, productId), eq(roots.mode, STAGING)));
    expect(row?.status).toBe("active");
  } finally {
    await issuer.close();
  }
});
