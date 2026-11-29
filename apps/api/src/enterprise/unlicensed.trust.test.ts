import { afterEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { revocationLists, roots } from "@marquekey/db/trust";
import { LICENSE_TYP } from "@marquekey/format/schemas";
import { parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { verifyBundle } from "@marquekey/format/verify";
import { numericDate } from "@marquekey/platform/time";
import { count, eq } from "drizzle-orm";
import { refreshActivationDocument } from "../activations/activations.documents.ts";
import type { Tx } from "../infra/context.ts";
import { useHarness } from "../infra/testing.ts";
import { type LicenseSetup, reloadActivation, withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { instanceJkt } from "../trust/testing/trust.fixtures.ts";
import { unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_trust");
const lab = unlicensedLab(harness);
const OLD = "1.0.0";
const NEW = "2.0.0";

afterEach(lab.reset);

const rootsPath = (setup: LicenseSetup) => `/v1/products/${setup.scope.productId}/roots`;

async function activationAt(setup: LicenseSetup, version: string) {
  const row = await makeActivation(setup.ctx, { license: setup.license, instanceJkt: await instanceJkt() });
  await harness.db.update(activations).set({ version }).where(eq(activations.id, row.id));
  return reloadActivation(harness, row.id);
}

async function midRotation() {
  const setup = await withLicense(harness);
  const oldBuild = await activationAt(setup, OLD);
  const newBuild = await activationAt(setup, NEW);
  const added = await harness.request(setup.owner, "POST", rootsPath(setup), { minVersion: NEW });
  expect(added.status, added.text).toBe(201);
  const root = added.json as { id: string; publicKey: string };
  const promoted = await harness.request(setup.owner, "POST", `${rootsPath(setup)}/${root.id}/promote`, {
    force: true,
  });
  expect(promoted.status, promoted.text).toBe(200);
  return { setup, root, oldBuild, newBuild };
}

const issuerOf = (bundle: string | null) =>
  parseCompactJws(parseBundle(bundle ?? "", LICENSE_TYP).certificate, "issuer+jwt").payload.iss;

const verifies = (activation: Awaited<ReturnType<typeof activationAt>>, bundle: string | null, publicKey: string) =>
  verifyBundle(bundle ?? "", {
    product: activation.productId,
    roots: [publicKey],
    instance: activation.instanceJkt,
    now: numericDate(harness.clock.now()),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });

const rootRows = async (productId: string) =>
  (await harness.db.select({ n: count() }).from(roots).where(eq(roots.productId, productId)))[0]?.n ?? 0;

test("active roots keep verifying and each activation gets the certificate of the root its version knows in the middle of a rotation", async () => {
  const { setup, root, oldBuild, newBuild } = await midRotation();
  const locked = await lab.lock();
  const old = await locked.deps.db.transaction((tx: Tx) => refreshActivationDocument(locked.deps, tx, oldBuild));
  const fresh = await locked.deps.db.transaction((tx: Tx) => refreshActivationDocument(locked.deps, tx, newBuild));
  expect((await verifies(oldBuild, old.bundle, setup.publicKey)).state.result).toBe("valid");
  expect((await verifies(newBuild, fresh.bundle, root.publicKey)).state.result).toBe("valid");
  expect(issuerOf(old.bundle)).not.toBe(issuerOf(fresh.bundle));
  await expect(verifies(oldBuild, old.bundle, root.publicKey)).rejects.toThrow();
});

test("the revocation lists per root keep being delivered without trust.rotation", async () => {
  const { setup } = await midRotation();
  const locked = await lab.lock();
  const revoked = await locked.app.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  expect(revoked.status, revoked.text).toBe(200);
  const lists = await harness.db
    .select()
    .from(revocationLists)
    .where(eq(revocationLists.productId, setup.scope.productId));
  expect(new Set(lists.map((row) => row.rootId)).size).toBe(2);
});

test("adding, promoting and retiring roots answers 403 and leaves the roots as they were", async () => {
  const { setup, root } = await midRotation();
  const locked = await lab.lock();
  const before = await rootRows(setup.scope.productId);
  const writes: [string, string, unknown][] = [
    ["POST", rootsPath(setup), {}],
    ["PATCH", `${rootsPath(setup)}/${root.id}`, { minVersion: "3.0.0" }],
    ["POST", `${rootsPath(setup)}/${root.id}/promote`, {}],
    ["POST", `${rootsPath(setup)}/${setup.trust.root?.id}/retire`, {}],
  ];
  for (const [method, path, body] of writes) {
    const refused = await locked.app.request(setup.owner, method, path, body);
    expect([method, path, refused.status, refused.json]).toEqual([
      method,
      path,
      403,
      expect.objectContaining({ code: "feature_not_licensed", capability: "trust.rotation" }),
    ]);
  }
  expect(await rootRows(setup.scope.productId)).toBe(before);
});

test("the adoption view and the root list stay read only without trust.rotation", async () => {
  const { setup } = await midRotation();
  const locked = await lab.lock();
  expect((await locked.app.request(setup.owner, "GET", rootsPath(setup))).status).toBe(200);
  const adoption = await locked.app.request(setup.owner, "GET", `${rootsPath(setup)}/adoption`);
  expect(adoption.status).toBe(200);
  expect((adoption.json as { roots: unknown[] }).roots.length).toBeGreaterThan(0);
});
