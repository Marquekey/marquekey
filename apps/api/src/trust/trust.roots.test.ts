import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { productModes } from "@marquekey/db/products";
import { issuerCertificates, roots } from "@marquekey/db/trust";
import { verifyBundle } from "@marquekey/format/verify";
import { SECONDS } from "@marquekey/platform/time";
import { type RootFile, readRootFile, rootFileOf, rootSignerOf, signIssuerCertificate } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import {
  backupOf,
  bundleFor,
  type Change,
  issuersOf,
  nowSeconds,
  type Trust,
  withProduct,
  withRoot,
} from "./testing/trust.fixtures.ts";
import { rootAad } from "./trust.service.ts";
import { activeSigner } from "./trust.sign.ts";

const harness = useHarness("trust_roots");

async function resigned(file: RootFile, edits: Partial<RootFile>) {
  const { sig: _sig, ...rest } = { ...file, ...edits };
  return rootFileOf({
    vendor: rest.vendor,
    product: rest.product,
    root: { kid: rest.kid, mode: rest.mode, publicKey: rest.publicKey, privateKey: rest.privateKey },
    revocation: rest.revocation,
    subs: rest.subs,
    subKeys: new Map(Object.entries(rest.subKeys ?? {})),
  });
}

test("creating a root generates the root and an active issuer whose documents verify with the public key", async () => {
  const setup = await withRoot(harness);
  expect(setup.publicKey).toMatch(/^mk_pub_test_[A-Za-z0-9_-]{2646}$/);
  expect(setup.activeKid).toMatch(/^iss_/);
  const read = await harness.request(setup.owner, "GET", `${setup.path}/root`);
  expect(read.json).toEqual(setup.trust);
  expect(JSON.stringify(read.json)).not.toMatch(/privateKey|private_key/);
  const { bundle, jkt, now } = await bundleFor(harness, setup.scope);
  const verified = await verifyBundle(bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: jkt,
    now,
  });
  expect(verified.state).toEqual({ result: "valid" });
  expect(verified.certificate).toMatchObject({
    sub: setup.activeKid,
    cap: ["license.issue", "artifact.sign"],
    features: ["*"],
    mdl: 400 * SECONDS.day,
    nbf: now - SECONDS.day,
    exp: now + 365 * SECONDS.day,
    grace: 30 * SECONDS.day,
  });
  expect((await harness.request(setup.owner, "POST", `${setup.path}/root`)).json).toMatchObject({
    code: "root_exists",
  });
});

test("test and live roots are different keys and a test document does not verify with the live key", async () => {
  const setup = await withRoot(harness);
  const liveOwner = { ...setup.owner, mode: "live" as const };
  const livePath = `/v1/products/${setup.scope.productId}/modes/live`;
  const live = await harness.request(liveOwner, "POST", `${livePath}/root`);
  const livePublicKey = (live.json as Trust).root?.publicKey ?? "";
  expect(livePublicKey).toMatch(/^mk_pub_live_/);
  const { bundle, jkt, now } = await bundleFor(harness, setup.scope);
  await expect(
    verifyBundle(bundle, { product: setup.scope.productId, roots: [livePublicKey], instance: jkt, now }),
  ).rejects.toMatchObject({ code: "mode_mismatch" });
  expect((await harness.request(setup.owner, "GET", `${livePath}/root`)).json).toMatchObject({ code: "mode_mismatch" });
});

test("a sealed root opens only under its own vendor, product, mode and id", async () => {
  const a = await withRoot(harness);
  const b = await withRoot(harness);
  const [rowA] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, a.trust.root?.id ?? ""));
  const sealed = rowA?.privateKeyEnc ?? "";
  const rootId = rowA?.id ?? "";
  const own = { vendorId: a.scope.vendorId };
  expect(sealed).toMatch(/^v2\./);
  expect(await harness.deps.secrets.open(harness.db, own, sealed, rootAad(a.scope, rootId))).toHaveLength(86);
  for (const aad of [
    rootAad({ ...a.scope, mode: "live" }, rootId),
    rootAad({ ...a.scope, productId: b.scope.productId }, rootId),
    rootAad(a.scope, b.trust.root?.id ?? ""),
  ]) {
    await expect(harness.deps.secrets.open(harness.db, own, sealed, aad)).rejects.toThrow();
  }
  await harness.db
    .update(roots)
    .set({ privateKeyEnc: sealed })
    .where(eq(roots.id, b.trust.root?.id ?? ""));
  const moved = await harness.request(b.owner, "POST", `${b.path}/root/backup`);
  expect(moved.status).toBe(503);
  expect(moved.json).toMatchObject({ code: "issuer_unavailable" });
});

test("with a wrong key encryption key the server answers issuer_unavailable instead of failing", async () => {
  const setup = await withRoot(harness);
  const wrong = harness.withKek(randomBytes(32).toString("base64"));
  await expect(
    wrong.deps.db.transaction((tx) => activeSigner(wrong.deps, tx, setup.scope, null)),
  ).rejects.toMatchObject({
    code: "issuer_unavailable",
  });
  for (const path of [
    `${setup.path}/issuers/rotate`,
    `${setup.path}/root/backup`,
    `/v1/issuers/${setup.activeKid}/revoke`,
  ]) {
    const response = await wrong.request(setup.owner, "POST", path);
    expect(response.status).toBe(503);
    expect(response.json).toMatchObject({ code: "issuer_unavailable" });
  }
});

test("only the owner with a dashboard session and a recent sign-in manages the root", async () => {
  const setup = await withProduct(harness);
  const path = `${setup.path}/root`;
  expect((await harness.request({ ...setup.owner, role: "admin" }, "POST", path)).status).toBe(403);
  expect((await harness.request({ ...setup.owner, credential: "api_key" }, "POST", path)).json).toMatchObject({
    code: "panel_session_required",
  });
  const stale = { ...setup.owner, authenticatedAt: new Date(harness.clock.now().getTime() - SECONDS.day * 1000) };
  expect((await harness.request(stale, "POST", path)).json).toMatchObject({ code: "reauth_required" });
  expect((await harness.request({ ...setup.owner, credential: "api_key" }, "GET", path)).status).toBe(403);
});

test("the backup is a signed root file, is audited and imports back after the sealed copy is lost", async () => {
  const setup = await withRoot(harness);
  const { fileName, file } = await backupOf(harness, setup);
  expect(fileName).toMatch(/-test-root\.mkroot$/);
  expect((await readRootFile(file)).file).toMatchObject({
    vendor: setup.scope.vendorId,
    product: setup.scope.productId,
    mode: "test",
    subs: [setup.activeKid],
  });
  const trust = (await harness.request(setup.owner, "GET", `${setup.path}/root`)).json as Trust;
  expect(trust.root?.backupDownloadedAt).not.toBeNull();
  expect(await eventsOf(harness, setup.scope.vendorId, "root.backup_downloaded")).toHaveLength(1);
  const lost = `v1.${randomBytes(12).toString("base64url")}.${randomBytes(48).toString("base64url")}`;
  await harness.db
    .update(roots)
    .set({ privateKeyEnc: lost })
    .where(eq(roots.id, setup.trust.root?.id ?? ""));
  expect((await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).status).toBe(503);
  expect((await harness.request(setup.owner, "POST", `${setup.path}/root/import`, { file })).status).toBe(200);
  expect((await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).status).toBe(200);
});

test("a root file of another vendor, product, mode or root, or edited after signing, is rejected with 422", async () => {
  const a = await withRoot(harness);
  const b = await withRoot(harness);
  const { file } = await backupOf(harness, a);
  const importInto = (target: typeof b, body: unknown) =>
    harness.request(target.owner, "POST", `${target.path}/root/import`, { file: body });
  expect((await importInto(b, file)).json).toMatchObject({ code: "invalid_root_file" });
  for (const edit of [{ product: b.scope.productId }, { vendor: b.scope.vendorId }, { subs: [] }]) {
    expect((await importInto(b, { ...file, ...edit })).json).toMatchObject({ code: "invalid_root_file" });
  }
  const signedForB = await resigned(file, { vendor: b.scope.vendorId, product: b.scope.productId });
  expect((await importInto(b, signedForB)).json).toMatchObject({ code: "invalid_root_file" });
  const other = (await backupOf(harness, b)).file;
  expect((await importInto(a, { ...file, privateKey: other.privateKey })).json).toMatchObject({
    code: "invalid_root_file",
  });
});

test("a test root cannot be imported as live, even edited and signed again with its own key", async () => {
  const setup = await withRoot(harness);
  const { file } = await backupOf(harness, setup);
  const liveOwner = { ...setup.owner, mode: "live" as const };
  const livePath = `/v1/products/${setup.scope.productId}/modes/live`;
  const asLive = await resigned(file, {
    mode: "live",
    publicKey: file.publicKey.replace("mk_pub_test_", "mk_pub_live_"),
  });
  const response = await harness.request(liveOwner, "POST", `${livePath}/root/import`, { file: asLive });
  expect(response.json).toMatchObject({ code: "invalid_root_file" });
  expect((await harness.request(liveOwner, "GET", `${livePath}/root`)).json).toMatchObject({ root: null });
});

test("a compromised root stops signing, loses its sealed key and never comes back", async () => {
  const setup = await withRoot(harness);
  const { file } = await backupOf(harness, setup);
  const marked = await harness.request(setup.owner, "POST", `${setup.path}/root/compromised`);
  expect(marked.json).toMatchObject({ root: null, activeKid: null, compromisedRootId: setup.trust.root?.id });
  const [row] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, setup.trust.root?.id ?? ""));
  expect(row).toMatchObject({ status: "compromised", privateKeyEnc: null });
  await expect(harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, null))).rejects.toMatchObject(
    {
      code: "issuer_unavailable",
    },
  );
  expect((await harness.request(setup.owner, "POST", `${setup.path}/root/import`, { file })).json).toMatchObject({
    code: "invalid_root_file",
  });
  const other = await withProduct(harness);
  const moved = await resigned(file, { vendor: other.scope.vendorId, product: other.scope.productId });
  expect((await harness.request(other.owner, "POST", `${other.path}/root/import`, { file: moved })).json).toMatchObject(
    {
      code: "invalid_root_file",
    },
  );
  const fresh = await harness.request(setup.owner, "POST", `${setup.path}/root`);
  expect(fresh.status).toBe(201);
  expect((fresh.json as Trust).root?.publicKey).not.toBe(setup.publicKey);
  const [mode] = await harness.db
    .select()
    .from(productModes)
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  expect(mode?.rootId).toBe((fresh.json as Trust).root?.id ?? "");
});

test("imported subs are kept and never certified again for another key", async () => {
  const setup = await withRoot(harness);
  const rotated = (await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).json as {
    issuer: { kid: string };
  };
  const kid = rotated.issuer.kid;
  const { file } = await backupOf(harness, setup);
  expect(file.subs).toContain(kid);
  await harness.db.delete(issuerCertificates).where(eq(issuerCertificates.kid, kid));
  expect((await harness.request(setup.owner, "POST", `${setup.path}/root/import`, { file })).status).toBe(200);
  const [row] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, setup.trust.root?.id ?? ""));
  expect(row?.certifiedSubs).toContain(kid);
  const renewed = await harness.request(setup.owner, "POST", `/v1/issuers/${kid}/renew`);
  expect(renewed.json).toMatchObject({ code: "issuer_sub_taken" });
  expect((await issuersOf(harness, setup)).find((key) => key.kid === kid)?.current).toBeNull();
});

test("another vendor reaching import with a valid root file of vendor A sees the same as an unknown product", async () => {
  const a = await withRoot(harness);
  const b = await withProduct(harness);
  const { file } = await backupOf(harness, a);
  const foreign = await harness.request(b.owner, "POST", `${a.path}/root/import`, { file });
  const ghostPath = `/v1/products/${a.scope.productId.slice(0, -1)}0/modes/test/root/import`;
  const ghost = await harness.request(b.owner, "POST", ghostPath, { file });
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
  const [row] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, a.trust.root?.id ?? ""));
  expect(row?.publicKey).toBe(a.publicKey);
});

test("moving to chain with the current backup deletes the server copy and the root app signs from then on", async () => {
  const setup = await withRoot(harness);
  const { file } = await backupOf(harness, setup);
  const moved = await harness.request(setup.owner, "POST", `${setup.path}/root/chain`, { file });
  expect(moved.status).toBe(200);
  expect(moved.json).toMatchObject({
    trustMode: "chain",
    root: { publicKey: setup.publicKey, custody: "root_app", status: "active" },
    activeKid: setup.activeKid,
  });
  const [row] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, setup.trust.root?.id ?? ""));
  expect(row).toMatchObject({ custody: "root_app", privateKeyEnc: null });
  expect(await eventsOf(harness, setup.scope.vendorId, "root.custody_moved")).toHaveLength(1);
  const signed = await bundleFor(harness, setup.scope);
  expect(signed.kid).toBe(setup.activeKid);
  for (const action of ["backup", "chain"]) {
    const again = await harness.request(setup.owner, "POST", `${setup.path}/root/${action}`, { file });
    expect(again.json).toMatchObject({ code: "root_required" });
  }
  expect((await harness.request(setup.owner, "POST", `${setup.path}/root/import`, { file })).json).toMatchObject({
    code: "invalid_root_file",
  });
  const rotated = (await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).json as Change;
  expect(rotated.issuer.status).toBe("pending");
  expect(rotated.request).toMatch(/^ey/);
  const certificate = await signIssuerCertificate(await rootSignerOf(file), {
    product: setup.scope.productId,
    request: rotated.request ?? "",
    policy: { cap: ["license.issue"], features: ["*"], limits: {}, mdl: SECONDS.day, mac: 10 },
    now: nowSeconds(harness),
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    certified: new Map(file.subs.map((sub) => [sub, null])),
    newSub: () => rotated.issuer.kid,
  });
  const installed = await harness.request(setup.owner, "POST", `/v1/issuers/${rotated.issuer.kid}/certificate`, {
    certificate: certificate.token,
  });
  expect(installed.json).toMatchObject({ status: "active" });
});

test("moving to chain needs the current backup of this root: another root or an older backup is 422", async () => {
  const a = await withRoot(harness);
  const b = await withRoot(harness);
  const other = (await backupOf(harness, b)).file;
  const older = (await backupOf(harness, a)).file;
  const chain = (file: RootFile) => harness.request(a.owner, "POST", `${a.path}/root/chain`, { file });
  expect((await chain(other)).json).toMatchObject({ code: "invalid_root_file" });
  expect((await chain(await resigned(other, { product: a.scope.productId }))).json).toMatchObject({
    code: "invalid_root_file",
  });
  expect((await harness.request(a.owner, "POST", `${a.path}/issuers/rotate`)).status).toBe(200);
  expect((await chain(older)).json).toMatchObject({ code: "invalid_root_file" });
  expect(
    (await harness.request({ ...a.owner, role: "admin" }, "POST", `${a.path}/root/chain`, { file: older })).status,
  ).toBe(403);
  const [row] = await harness.db
    .select()
    .from(roots)
    .where(eq(roots.id, a.trust.root?.id ?? ""));
  expect(row).toMatchObject({ custody: "server" });
  expect(row?.privateKeyEnc).not.toBeNull();
  const current = (await backupOf(harness, a)).file;
  expect((await chain(current)).status).toBe(200);
});
