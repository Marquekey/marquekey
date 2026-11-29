import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { vendorKek } from "@marquekey/db/vendors";
import { verifyBundle } from "@marquekey/format/verify";
import { newId } from "@marquekey/platform/ids";
import { daysBefore } from "@marquekey/platform/time";
import { newRootKey, ROOT_FILE_MAX_SUBS, rootFileOf } from "@marquekey/root-signing";
import { largestRootFile } from "@marquekey/root-signing/testing";
import { asc, eq } from "drizzle-orm";
import { runCommand } from "../admin.ts";
import { discoverAdminCommands } from "../infra/admin.registry.ts";
import type { TestPrincipal } from "../infra/testing.ts";
import { useHarness } from "../infra/testing.ts";
import { backupOf, bundleFor, type Trust, withRoot } from "./testing/trust.fixtures.ts";

const harness = useHarness("trust_recovery");
const freshInstall = useHarness("trust_fresh_install");

interface RestoredProduct {
  id: string;
  modes: { mode: string; hasRoot: boolean }[];
}

async function withBothRoots() {
  const setup = await withRoot(harness);
  const liveOwner: TestPrincipal = { ...setup.owner, mode: "live" };
  const livePath = `/v1/products/${setup.scope.productId}/modes/live`;
  const live = await harness.request(liveOwner, "POST", `${livePath}/root`);
  expect(live.status).toBe(201);
  return { setup, liveOwner, livePath, livePublicKey: (live.json as Trust).root?.publicKey ?? "" };
}

test("after the KEK is lost, kek recover, importing the live root backup and rotating the issuer signs with the same root", async () => {
  const { setup, liveOwner, livePath, livePublicKey } = await withBothRoots();
  const backup = await harness.request(liveOwner, "POST", `${livePath}/root/backup`);
  const { file } = backup.json as { file: unknown };
  const scope = { ...setup.scope, mode: "live" as const };
  const swapped = harness.withKek(randomBytes(32).toString("base64"));
  expect((await swapped.request(liveOwner, "POST", `${livePath}/issuers/rotate`)).json).toMatchObject({
    code: "issuer_unavailable",
  });
  await expect(bundleFor(harness, scope, swapped.deps)).rejects.toMatchObject({ code: "issuer_unavailable" });
  expect((await swapped.request(liveOwner, "POST", `${livePath}/root/import`, { file })).json).toMatchObject({
    code: "issuer_unavailable",
  });
  const recovered = await runCommand(
    swapped.deps,
    ["kek", "recover", "--vendor", scope.vendorId, "--yes"],
    { out: () => undefined, err: () => undefined, stdin: async () => "" },
    await discoverAdminCommands(),
  );
  expect(recovered).toBe(0);
  expect((await swapped.request(liveOwner, "POST", `${livePath}/root/import`, { file })).status).toBe(200);
  expect((await swapped.request(liveOwner, "POST", `${livePath}/issuers/rotate`)).status).toBe(200);
  const { bundle, jkt, now } = await bundleFor(harness, scope, swapped.deps);
  const verified = await verifyBundle(bundle, {
    product: scope.productId,
    roots: [livePublicKey],
    instance: jkt,
    now,
  });
  expect(verified.state).toEqual({ result: "valid" });
  const keys = await harness.db
    .select({ version: vendorKek.version, status: vendorKek.status })
    .from(vendorKek)
    .where(eq(vendorKek.vendorId, scope.vendorId))
    .orderBy(asc(vendorKek.version));
  expect(keys).toEqual([
    { version: 1, status: "lost" },
    { version: 2, status: "active" },
  ]);
  await expect(bundleFor(harness, setup.scope, swapped.deps)).rejects.toMatchObject({ code: "issuer_unavailable" });
});

test("after losing the whole database, a new install restores the product from its root files and signs for it", async () => {
  const { setup, liveOwner, livePath, livePublicKey } = await withBothRoots();
  const revoked = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  expect(revoked.status).toBe(200);
  const testFile = (await backupOf(harness, setup)).file;
  const liveFile = ((await harness.request(liveOwner, "POST", `${livePath}/root/backup`)).json as { file: unknown })
    .file;
  expect(testFile.revocation).not.toBeNull();

  const owner: TestPrincipal = { vendorId: newId("ven_", freshInstall.clock.now()), mode: "test", resellerId: null };
  const restored = await freshInstall.request(owner, "POST", "/v1/products/restore", {
    slug: "restored",
    name: "Restored",
    roots: [testFile, liveFile],
  });
  expect(restored.status).toBe(201);
  const product = restored.json as RestoredProduct;
  expect(product.id).toBe(setup.scope.productId);
  expect(product.modes.map((mode) => [mode.mode, mode.hasRoot])).toEqual([
    ["test", true],
    ["live", true],
  ]);
  const roots = await freshInstall.request(owner, "GET", `/v1/products/${product.id}/modes/test/root`);
  expect(roots.json).toMatchObject({ root: { publicKey: setup.publicKey }, revocationSeq: expect.any(Number) });
  const liveRoot = await freshInstall.request(
    { ...owner, mode: "live" },
    "GET",
    `/v1/products/${product.id}/modes/live/root`,
  );
  expect(liveRoot.json).toMatchObject({ root: { publicKey: livePublicKey } });

  for (const [mode, publicKey] of [
    ["test", setup.publicKey],
    ["live", livePublicKey],
  ] as const) {
    const scope = { vendorId: owner.vendorId, productId: product.id, mode };
    const { bundle, jkt, now, kid } = await bundleFor(freshInstall, scope);
    expect(testFile.subs).not.toContain(kid);
    const verified = await verifyBundle(bundle, {
      product: setup.scope.productId,
      roots: [publicKey],
      instance: jkt,
      now,
    });
    expect(verified.state).toEqual({ result: "valid" });
  }

  const again = await freshInstall.request(owner, "POST", "/v1/products/restore", {
    slug: "restored-again",
    name: "Restored again",
    roots: [testFile],
  });
  expect(again.json).toMatchObject({ code: "product_exists" });
});

test("restoring needs root files of one product with distinct modes and keys no other root holds", async () => {
  const a = await withRoot(harness);
  const b = await withRoot(harness);
  const fileA = (await backupOf(harness, a)).file;
  const fileB = (await backupOf(harness, b)).file;
  const owner: TestPrincipal = { vendorId: newId("ven_", freshInstall.clock.now()), mode: "test", resellerId: null };
  const restore = (roots: unknown[], slug: string, target = freshInstall) =>
    target.request(owner, "POST", "/v1/products/restore", { slug, name: "Restore", roots });
  expect((await restore([fileA, fileB], "mixed")).json).toMatchObject({ code: "invalid_root_file" });
  expect((await restore([fileA, fileA], "twice")).json).toMatchObject({ code: "invalid_root_file" });
  expect((await restore([{ ...fileA, subs: [] }], "edited")).json).toMatchObject({ code: "invalid_root_file" });
  const moved = await rootFileOf({
    vendor: fileA.vendor,
    product: newId("prod_", harness.clock.now()),
    root: { kid: fileA.kid, mode: fileA.mode, publicKey: fileA.publicKey, privateKey: fileA.privateKey },
    revocation: null,
    subs: [],
    subKeys: new Map(),
  });
  const reused = await restore([moved], "reused", harness);
  expect(reused.json).toMatchObject({ code: "invalid_root_file" });
  const stale = { ...owner, authenticatedAt: daysBefore(freshInstall.clock.now(), 1) };
  const unproven = await freshInstall.request(stale, "POST", "/v1/products/restore", {
    slug: "unproven",
    name: "Unproven",
    roots: [fileA],
  });
  expect(unproven.json).toMatchObject({ code: "reauth_required" });
});

test("a .mkroot with the most subs restores the product with the same id, and one whose public key is not the one of its seeds is invalid_root_file (PQ test 13)", async () => {
  const owner: TestPrincipal = { vendorId: newId("ven_", freshInstall.clock.now()), mode: "test", resellerId: null };
  const vendor = newId("ven_", harness.clock.now());
  const product = newId("prod_", harness.clock.now());
  const now = Math.floor(freshInstall.clock.now().getTime() / 1000);
  const [testFile, liveFile] = await Promise.all(
    (["test", "live"] as const).map(async (mode) =>
      largestRootFile({ vendor, product, root: await newRootKey(mode), now }),
    ),
  );
  const body = { slug: "largest", name: "Largest", roots: [testFile, liveFile] };
  expect(JSON.stringify(body).length).toBeGreaterThan(1024 * 1024);
  const restored = await freshInstall.request(owner, "POST", "/v1/products/restore", body);
  expect(restored.status).toBe(201);
  expect((restored.json as RestoredProduct).id).toBe(product);
  const stored = await freshInstall.request(owner, "GET", `/v1/products/${product}/modes/test/root`);
  expect(stored.json).toMatchObject({ root: { publicKey: testFile?.publicKey } });
  expect(testFile?.subs).toHaveLength(ROOT_FILE_MAX_SUBS);

  const small = await rootFileOf({
    vendor,
    product: newId("prod_", harness.clock.now()),
    root: await newRootKey("test"),
    revocation: null,
    subs: [],
    subKeys: new Map(),
  });
  const other = await newRootKey("test");
  for (const [slug, file] of [
    ["other-public-key", { ...small, publicKey: other.publicKey }],
    ["other-kid", { ...small, kid: other.kid }],
  ] as const) {
    const rejected = await freshInstall.request(owner, "POST", "/v1/products/restore", {
      slug,
      name: "X",
      roots: [file],
    });
    expect(rejected.status).toBe(422);
    expect(rejected.json).toMatchObject({ code: "invalid_root_file" });
  }
});
