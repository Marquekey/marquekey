import { expect, test } from "bun:test";
import { kmsKeys } from "@marquekey/db/enterprise/kms";
import { notificationEvents } from "@marquekey/db/notifications";
import { issuerCertificates, roots } from "@marquekey/db/trust";
import { newId } from "@marquekey/platform/ids";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { newRootKey, reissueIssuerCertificate, rootSignerOf } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { kmsCredentialsAad } from "../enterprise/kms/kms.signer.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { type Setup, withRoot } from "./testing/trust.fixtures.ts";
import { currentCertificate, storeCertificate } from "./trust.certificates.ts";
import { claimsOfCertificate } from "./trust.multiroot.ts";
import { checkCertificate, renewDueCertificates } from "./trust.renewal.ts";
import { setModeTrust } from "./trust.service.ts";

const harness = useHarness("trust_renewal");

async function withFailingKmsRoot(setup: Setup) {
  const { scope } = setup;
  const kid = setup.activeKid;
  const main = await currentCertificate(harness.db, scope, kid);
  if (!main) {
    throw new Error("no certificate");
  }
  const kmsId = newId("kms_", harness.clock.now());
  const credentialsEnc = await harness.sealForFixtures(
    harness.sql,
    scope.vendorId,
    JSON.stringify({ address: "https://vault.invalid", token: "t" }),
    kmsCredentialsAad({ id: kmsId, vendorId: scope.vendorId }),
  );
  const second = await newRootKey("test");
  await harness.db.insert(kmsKeys).values({
    id: kmsId,
    vendorId: scope.vendorId,
    provider: "vault_transit",
    keyRef: "transit/root@1",
    publicKey: second.publicKey.split(".").at(-1) ?? second.publicKey,
    purpose: "root",
    credentialsEnc,
  });
  const rootId = newId("root_", harness.clock.now());
  await harness.db.insert(roots).values({
    id: rootId,
    ...scope,
    publicKey: second.publicKey,
    custody: "kms",
    kmsKeyId: kmsId,
    status: "active",
    minVersion: "2.0.0",
    createdAt: harness.clock.now(),
  });
  const claims = claimsOfCertificate(main.token);
  const side = await reissueIssuerCertificate(await rootSignerOf(second), {
    product: scope.productId,
    sub: kid,
    jwk: claims.cnf.jwk,
    policy: {
      cap: claims.cap as never,
      features: claims.features,
      limits: claims.limits,
      mdl: claims.mdl,
      mac: claims.mac,
    },
    now: numericDate(harness.clock.now()),
    lifetimeSeconds: claims.exp - claims.iat,
    graceSeconds: claims.grace,
  });
  await harness.db.transaction((tx) =>
    storeCertificate(tx, scope, {
      kid,
      rootId,
      token: side.token,
      claims: side.claims,
      scheduled: false,
      at: harness.clock.now(),
    }),
  );
  return { kid, main, kmsRootId: rootId, mainRootId: main.rootId };
}

async function certificateOf(setup: Setup, rootId: string | null) {
  const rows = await harness.db
    .select()
    .from(issuerCertificates)
    .where(and(eq(issuerCertificates.vendorId, setup.scope.vendorId), eq(issuerCertificates.kid, setup.activeKid)));
  return rows
    .filter((row) => row.rootId === rootId && !row.scheduled)
    .sort((a, b) => b.exp.getTime() - a.exp.getTime())[0];
}

async function expiringNotices(setup: Setup) {
  return harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, setup.scope.vendorId), eq(notificationEvents.type, "certificate.expiring")),
    );
}

test("a failing KMS on a second root does not undo the renewal of the current root and leaves a notice", async () => {
  const setup = await withRoot(harness);
  const { main, kmsRootId, mainRootId } = await withFailingKmsRoot(setup);
  harness.clock.advance(320 * SECONDS.day * 1000);
  await renewDueCertificates(harness.deps);
  const renewed = await currentCertificate(harness.db, setup.scope, setup.activeKid);
  expect(renewed?.rootId).toBe(mainRootId);
  expect(renewed?.exp.getTime()).toBeGreaterThan(main.exp.getTime());
  expect(await eventsOf(harness, setup.scope.vendorId, "kms_key.failed")).toHaveLength(1);
  const side = await certificateOf(setup, kmsRootId);
  expect(side?.exp.getTime()).toBe(main.exp.getTime());
  expect(await expiringNotices(setup)).toHaveLength(1);
  expect(await eventsOf(harness, setup.scope.vendorId, "issuer.certificate_expiring")).toHaveLength(1);
});

test("a failing KMS on the current root does not undo the renewal of the other root and leaves a notice", async () => {
  const setup = await withRoot(harness);
  const { main, kmsRootId, mainRootId } = await withFailingKmsRoot(setup);
  await harness.db.transaction((tx) => setModeTrust(tx, setup.scope, { rootId: kmsRootId }));
  harness.clock.advance(320 * SECONDS.day * 1000);
  await checkCertificate(harness.deps, setup.scope);
  const other = await certificateOf(setup, mainRootId);
  expect(other?.exp.getTime()).toBeGreaterThan(main.exp.getTime());
  const current = await currentCertificate(harness.db, setup.scope, setup.activeKid);
  expect(current?.rootId).toBe(kmsRootId);
  expect(current?.exp.getTime()).toBe(main.exp.getTime());
  expect(await eventsOf(harness, setup.scope.vendorId, "kms_key.failed")).toHaveLength(1);
  expect(await expiringNotices(setup)).toHaveLength(1);
});

test("an error of any kind in the co-signing of a second root does not undo the renewal of the current root", async () => {
  const setup = await withRoot(harness);
  const { main, kmsRootId, mainRootId } = await withFailingKmsRoot(setup);
  const deps = {
    ...harness.deps,
    outbound: {
      ...harness.deps.outbound,
      fetch: async () => {
        throw new Error("co-signing failed");
      },
    },
  };
  harness.clock.advance(320 * SECONDS.day * 1000);
  await checkCertificate(deps, setup.scope);
  const renewed = await currentCertificate(harness.db, setup.scope, setup.activeKid);
  expect(renewed?.rootId).toBe(mainRootId);
  expect(renewed?.exp.getTime()).toBeGreaterThan(main.exp.getTime());
  const side = await certificateOf(setup, kmsRootId);
  expect(side?.exp.getTime()).toBe(main.exp.getTime());
  expect(await expiringNotices(setup)).toHaveLength(1);
  expect(await eventsOf(harness, setup.scope.vendorId, "issuer.certificate_expiring")).toHaveLength(1);
});
