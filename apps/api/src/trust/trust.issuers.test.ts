import { expect, test } from "bun:test";
import { notificationEvents } from "@marquekey/db/notifications";
import { productModes } from "@marquekey/db/products";
import { issuerCertificates, issuerKeys } from "@marquekey/db/trust";
import { verifyBundle } from "@marquekey/format/verify";
import { SECONDS } from "@marquekey/platform/time";
import {
  generateKeyPair,
  issuerPolicy,
  issuerRequestFor,
  keyThumbprintOf,
  type RootSigner,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { runConcurrently, useHarness } from "../infra/testing.ts";
import { toChain } from "./testing/trust.chain.ts";
import {
  backupOf,
  bundleFor,
  type Change,
  type IssuerView,
  issuersOf,
  nowSeconds,
  rootSigner,
  type Setup,
  withProduct,
  withRoot,
} from "./testing/trust.fixtures.ts";
import { checkCertificate } from "./trust.renewal.ts";
import { issuerJwk, issuerSigningKey } from "./trust.service.ts";
import { activeSigner } from "./trust.sign.ts";

const harness = useHarness("trust_issuers");
const POLICY = { cap: ["license.issue" as const], features: ["*"], limits: {}, mdl: SECONDS.day, mac: 10 };

async function verify(setup: Setup, bundle: string, jkt: string) {
  return verifyBundle(bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: jkt,
    now: nowSeconds(harness),
  });
}

test("rotating creates and activates a new issuer and retires the previous one", async () => {
  const setup = await withRoot(harness);
  const old = await bundleFor(harness, setup.scope);
  harness.clock.advance(1000);
  const change = (await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).json as Change;
  expect(change).toMatchObject({ issuer: { status: "active" }, request: null });
  expect(change.issuer.kid).not.toBe(setup.activeKid);
  expect((await issuersOf(harness, setup)).map((key) => [key.kid, key.status])).toEqual([
    [change.issuer.kid, "active"],
    [setup.activeKid, "retired"],
  ]);
  expect((await verify(setup, old.bundle, old.jkt)).state).toEqual({ result: "valid" });
  expect((await bundleFor(harness, setup.scope)).kid).toBe(change.issuer.kid);
});

test("renewing installs a new certificate for the same key", async () => {
  const setup = await withRoot(harness);
  const [before] = await issuersOf(harness, setup);
  harness.clock.advance(100 * SECONDS.day * 1000);
  const renewed = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/renew`);
  const after = (renewed.json as Change).issuer;
  expect(after.kid).toBe(setup.activeKid);
  expect(Date.parse(after.current?.exp ?? "")).toBeGreaterThan(Date.parse(before?.current?.exp ?? ""));
  const fresh = await bundleFor(harness, setup.scope);
  expect((await verify(setup, fresh.bundle, fresh.jkt)).state).toEqual({ result: "valid" });
});

async function scheduledCertificate(setup: Setup, root: RootSigner, startsInDays: number) {
  const [key] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.kid, setup.activeKid)));
  if (!key) {
    throw new Error(`issuer ${setup.activeKid} was not found`);
  }
  const jwk = issuerJwk(key);
  const signingKey = await issuerSigningKey(harness.deps, harness.db, setup.scope, key);
  const at = nowSeconds(harness) + (startsInDays + 1) * SECONDS.day;
  const request = await issuerRequestFor({
    key: { jwk, signingKey },
    product: setup.scope.productId,
    mode: "test",
    sub: setup.activeKid,
    want: POLICY,
    now: at,
  });
  const signed = await signIssuerCertificate(root, {
    product: setup.scope.productId,
    request,
    policy: POLICY,
    now: at,
    lifetimeSeconds: 400 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => setup.activeKid,
    forceSub: true,
  });
  return { token: signed.token, startsAt: (at - SECONDS.day) * 1000 };
}

test("a scheduled certificate is promoted exactly once under concurrent signers", async () => {
  const setup = await withRoot(harness);
  const { token, startsAt } = await scheduledCertificate(setup, await rootSigner(harness, setup), 10);
  const installed = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/certificate`, {
    certificate: token,
  });
  expect((installed.json as IssuerView).next?.nbf).toBe(new Date(startsAt).toISOString());
  harness.clock.set(new Date(startsAt + 1000));
  const results = await runConcurrently(8, () =>
    harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, null)),
  );
  for (const result of results) {
    expect(result.status === "fulfilled" && result.value.certificate).toBe(token);
  }
  expect(await eventsOf(harness, setup.scope.vendorId, "issuer.certificate_promoted")).toHaveLength(1);
  const scheduled = await harness.db
    .select()
    .from(issuerCertificates)
    .where(and(eq(issuerCertificates.productId, setup.scope.productId), eq(issuerCertificates.scheduled, true)));
  expect(scheduled).toHaveLength(0);
});

test("a renewal that starts after the current certificate expires, or of another root, is rejected", async () => {
  const setup = await withRoot(harness);
  const late = await scheduledCertificate(setup, await rootSigner(harness, setup), 500);
  const install = (certificate: string) =>
    harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/certificate`, { certificate });
  expect((await install(late.token)).json).toMatchObject({ code: "invalid_certificate" });
  const foreign = await scheduledCertificate(setup, await rootSigner(harness, await withRoot(harness)), 10);
  expect((await install(foreign.token)).status).toBe(422);
  expect((await install("not-a-token")).json).toMatchObject({ code: "invalid_certificate" });
});

test("concurrent rotations leave exactly one active issuer, the one the mode points to", async () => {
  const setup = await withRoot(harness);
  const results = await runConcurrently(5, () => harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`));
  expect(results.map((result) => result.status === "fulfilled" && result.value.status)).toEqual([
    200, 200, 200, 200, 200,
  ]);
  const active = (await issuersOf(harness, setup)).filter((key) => key.status === "active");
  expect(active).toHaveLength(1);
  const [mode] = await harness.db
    .select({ kid: productModes.activeIssuerKid })
    .from(productModes)
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  expect(mode?.kid).toBe(active[0]?.kid ?? "");
});

test("in chain mode a certificate for another key is rejected and a renewal returns a request", async () => {
  const setup = await withRoot(harness);
  const root = await toChain(harness, setup);
  const pending = (await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).json as Change;
  expect(pending).toMatchObject({ issuer: { status: "pending" } });
  const stranger = await generateKeyPair();
  const request = await issuerRequestFor({
    key: stranger,
    product: setup.scope.productId,
    mode: "test",
    sub: pending.issuer.kid,
    want: POLICY,
    now: nowSeconds(harness),
  });
  const wrong = await signIssuerCertificate(root, {
    product: setup.scope.productId,
    request,
    policy: POLICY,
    now: nowSeconds(harness),
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => pending.issuer.kid,
  });
  const rejected = await harness.request(setup.owner, "POST", `/v1/issuers/${pending.issuer.kid}/certificate`, {
    certificate: wrong.token,
  });
  expect(rejected.json).toMatchObject({ code: "invalid_certificate" });
  const renewal = (await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/renew`)).json as Change;
  expect(renewal.request).toMatch(/^ey/);
});

test("in chain mode the root renews the active issuer with the same sub, found by the thumbprint in the backup, which the server installs", async () => {
  const setup = await withRoot(harness);
  const { file } = await backupOf(harness, setup);
  const [active] = await harness.db
    .select({ publicKey: issuerKeys.publicKey })
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.kid, setup.activeKid)));
  expect(file.subKeys).toEqual({ [setup.activeKid]: await keyThumbprintOf(active?.publicKey ?? "") });
  const root = await toChain(harness, setup);
  harness.clock.advance(100 * SECONDS.day * 1000);
  const renewal = (await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/renew`)).json as Change;
  const signed = await signIssuerCertificate(root, {
    product: setup.scope.productId,
    request: renewal.request ?? "",
    policy: issuerPolicy(400),
    now: nowSeconds(harness),
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 30 * SECONDS.day,
    certified: new Map(file.subs.map((sub) => [sub, file.subKeys?.[sub] ?? null])),
    newSub: () => "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
  });
  expect(signed.claims.sub).toBe(setup.activeKid);
  const installed = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/certificate`, {
    certificate: signed.token,
  });
  expect(installed.status).toBe(200);
  expect((installed.json as IssuerView).current?.exp).toBe(new Date(signed.claims.exp * 1000).toISOString());
  const issued = await bundleFor(harness, setup.scope);
  expect(issued.kid).toBe(setup.activeKid);
  expect((await verify(setup, issued.bundle, issued.jkt)).state).toEqual({ result: "valid" });
});

test("another vendor reaching certificate install with a valid certificate of vendor A sees not found", async () => {
  const a = await withRoot(harness);
  const b = await withProduct(harness);
  const { token } = await scheduledCertificate(a, await rootSigner(harness, a), 10);
  const foreign = await harness.request(b.owner, "POST", `/v1/issuers/${a.activeKid}/certificate`, {
    certificate: token,
  });
  const ghost = await harness.request(b.owner, "POST", `/v1/issuers/${a.activeKid.slice(0, -1)}0/certificate`, {
    certificate: token,
  });
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
  const scheduled = await harness.db.select().from(issuerCertificates).where(eq(issuerCertificates.scheduled, true));
  expect(scheduled.filter((row) => row.kid === a.activeKid)).toHaveLength(0);
});

test("the daily check renews in simple mode and warns once in chain mode", async () => {
  const setup = await withRoot(harness);
  const [current] = await issuersOf(harness, setup);
  harness.clock.set(new Date(Date.parse(current?.current?.exp ?? "") - 30 * SECONDS.day * 1000));
  await checkCertificate(harness.deps, setup.scope);
  const [renewed] = await issuersOf(harness, setup);
  expect(renewed?.current?.id).not.toBe(current?.current?.id);
  expect(await eventsOf(harness, setup.scope.vendorId, "issuer.certificate_installed")).toHaveLength(2);
  const chain = await withRoot(harness);
  await toChain(harness, chain);
  const [chained] = await issuersOf(harness, chain);
  harness.clock.set(new Date(Date.parse(chained?.current?.exp ?? "") - 30 * SECONDS.day * 1000));
  await checkCertificate(harness.deps, chain.scope);
  await checkCertificate(harness.deps, chain.scope);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, chain.scope.vendorId), eq(notificationEvents.type, "certificate.expiring")),
    );
  expect(notices).toHaveLength(1);
  expect(await eventsOf(harness, chain.scope.vendorId, "issuer.certificate_expiring")).toHaveLength(1);
});
