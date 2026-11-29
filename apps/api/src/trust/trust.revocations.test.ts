import { expect, test } from "bun:test";
import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerKeys, revokedIssuers, roots } from "@marquekey/db/trust";
import { verifyBundle, verifyRevocationList } from "@marquekey/format/verify";
import { newId } from "@marquekey/platform/ids";
import { SECONDS } from "@marquekey/platform/time";
import {
  distributionPolicy,
  generateKeyPair,
  issuerRequestFor,
  signIssuerCertificate,
  signRevocationList,
} from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { toChain } from "./testing/trust.chain.ts";
import { bundleFor, type Change, nowSeconds, type Setup, withRoot } from "./testing/trust.fixtures.ts";
import { certifyResellerIssuer, withReseller } from "./testing/trust.resellers.ts";
import { currentRevocation } from "./trust.revocations.ts";
import { activeSigner } from "./trust.sign.ts";

const harness = useHarness("trust_revocations");
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>';

async function verify(setup: Setup, bundle: string, jkt: string) {
  return verifyBundle(bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    instance: jkt,
    now: nowSeconds(harness),
  });
}

function listOf(setup: Setup, token: string) {
  return verifyRevocationList(token, { product: setup.scope.productId, roots: [setup.publicKey], mod: "test" });
}

test("revoking the active issuer activates a new one first and publishes the whole list with a clock seq", async () => {
  const setup = await withRoot(harness);
  const old = await bundleFor(harness, setup.scope);
  const revoked = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  const outcome = revoked.json as { activeKid: string; seq: number };
  expect(revoked.json).toMatchObject({
    revokedKid: setup.activeKid,
    seq: nowSeconds(harness),
    revocationPending: false,
  });
  expect(outcome.activeKid).not.toBe(setup.activeKid);
  const list = (await currentRevocation(harness.db, setup.scope)) ?? "";
  const served = await harness.request(null, "GET", `/v1/instance/revocations?aud=${setup.scope.productId}&mod=test`);
  expect(served.text).toBe(list);
  expect(served.headers.get("cache-control")).toBe("public, max-age=300");
  expect((await listOf(setup, served.text)).revoked).toEqual([setup.activeKid]);
  expect(await verify(setup, `${old.bundle}~${list}`, old.jkt)).toMatchObject({
    state: { result: "expired", reason: "issuer_revoked" },
  });
  const fresh = await bundleFor(harness, setup.scope);
  expect(fresh.kid).toBe(outcome.activeKid);
  expect((await verify(setup, fresh.bundle, fresh.jkt)).state).toEqual({ result: "valid" });
  const second = await harness.request(setup.owner, "POST", `/v1/issuers/${outcome.activeKid}/revoke`);
  expect(second.json).toMatchObject({ seq: nowSeconds(harness) + 1 });
  const again = await harness.request(setup.owner, "POST", `/v1/issuers/${outcome.activeKid}/revoke`);
  expect(again.json).toMatchObject({ seq: nowSeconds(harness) + 1 });
  const both = await listOf(setup, (await currentRevocation(harness.db, setup.scope)) ?? "");
  expect(both.revoked.sort()).toEqual([setup.activeKid, outcome.activeKid].sort());
  expect(await eventsOf(harness, setup.scope.vendorId, "issuer.revoked")).toHaveLength(2);
});

test("a revoke that commits while a document is being signed waits for that signing to finish", async () => {
  const setup = await withRoot(harness);
  const pending: { revoke?: Promise<{ status: number }>; isDone: boolean } = { isDone: false };
  const signedKid = await harness.db.transaction(async (tx) => {
    const signer = await activeSigner(harness.deps, tx, setup.scope, null);
    pending.revoke = harness.request(setup.owner, "POST", `/v1/issuers/${signer.kid}/revoke`).then((response) => {
      pending.isDone = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pending.isDone).toBe(false);
    const [key] = await tx.select({ status: issuerKeys.status }).from(issuerKeys).where(eq(issuerKeys.kid, signer.kid));
    expect(key?.status).toBe("active");
    return signer.kid;
  });
  expect((await pending.revoke)?.status).toBe(200);
  const after = await harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, null));
  expect(after.kid).not.toBe(signedKid);
});

test("the revocations endpoint answers 204 without lists and 400 without a product", async () => {
  const setup = await withRoot(harness);
  const path = `/v1/instance/revocations?aud=${setup.scope.productId}`;
  expect((await harness.request(null, "GET", `${path}&mod=test`)).status).toBe(204);
  expect((await harness.request(null, "GET", `${path}&mod=live`)).status).toBe(204);
  expect((await harness.request(null, "GET", "/v1/instance/revocations")).status).toBe(400);
});

test("in chain mode the root app signs the list: newer, keeping trusted issuers and never the active one", async () => {
  const setup = await withRoot(harness);
  const root = await toChain(harness, setup);
  const upload = (revocation: string, target = setup) =>
    harness.request(target.owner, "POST", `${target.path}/revocations`, { revocation });
  const sign = (revoked: { kid: string; at: number }[], previousSeq: number | null, now = nowSeconds(harness)) =>
    signRevocationList(root, { product: setup.scope.productId, previousSeq, revoked, now });
  expect((await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`)).json).toMatchObject({
    code: "certificate_missing",
  });
  const activeOut = await sign([{ kid: setup.activeKid, at: nowSeconds(harness) }], null);
  expect((await upload(activeOut.token)).json).toMatchObject({ code: "certificate_missing" });
  const unknownKid = newId("iss_", harness.clock.now());
  const first = await sign([{ kid: unknownKid, at: nowSeconds(harness) }], null);
  expect((await upload(first.token)).json).toEqual({ seq: first.seq, revoked: [unknownKid] });
  expect((await upload((await sign([], null, nowSeconds(harness) - 10)).token)).json).toMatchObject({
    code: "revocation_regression",
  });
  expect((await upload((await sign([], first.seq)).token)).json).toMatchObject({ code: "revocation_regression" });
  expect(await currentRevocation(harness.db, setup.scope)).toBe(first.token);
  const other = await withRoot(harness);
  const foreign = await upload(first.token, { ...other, path: setup.path });
  const ghost = await harness.request(
    other.owner,
    "POST",
    `/v1/products/${setup.scope.productId.slice(0, -1)}0/modes/test/revocations`,
    {
      revocation: first.token,
    },
  );
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
});

test("a list is uploaded only in chain mode", async () => {
  const setup = await withRoot(harness);
  expect(
    (await harness.request(setup.owner, "POST", `${setup.path}/revocations`, { revocation: "a.b.c" })).status,
  ).toBe(400);
});

test("a root whose list would pass the format limit refuses to revoke", async () => {
  const setup = await withRoot(harness);
  const rotated = (await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`)).json as Change;
  const [root] = await harness.db.select().from(roots).where(eq(roots.productId, setup.scope.productId));
  await harness.db.insert(revokedIssuers).values(
    Array.from({ length: 500 }, () => ({
      ...setup.scope,
      rootId: root?.id ?? "",
      kid: newId("iss_", harness.clock.now()),
      revokedAt: harness.clock.now(),
    })),
  );
  const response = await harness.request(setup.owner, "POST", `/v1/issuers/${setup.activeKid}/revoke`);
  expect(response.json).toMatchObject({ code: "revocation_list_full" });
  const [key] = await harness.db
    .select({ status: issuerKeys.status })
    .from(issuerKeys)
    .where(and(eq(issuerKeys.kid, rotated.issuer.kid)));
  expect(key?.status).toBe("active");
});

test("an uploaded list revokes a distribution issuer: it stops signing and stays trusted until its certificate ends", async () => {
  const setup = await withRoot(harness);
  const schema = await harness.request(setup.owner, "POST", "/v1/distribution/schemas", {
    productId: setup.scope.productId,
    schema: { type: "object", properties: { productName: { type: "string" } } },
    assetSlots: { favicon: { required: true, types: ["svg"] } },
  });
  expect(schema.status).toBe(201);
  const root = await toChain(harness, setup);
  const now = nowSeconds(harness);
  const pair = await generateKeyPair();
  const kid = newId("dis_", harness.clock.now());
  const policy = distributionPolicy(365 * SECONDS.day);
  const request = await issuerRequestFor({
    key: pair,
    product: setup.scope.productId,
    mode: "test",
    sub: kid,
    want: policy,
    now,
  });
  const { token } = await signIssuerCertificate(root, {
    product: setup.scope.productId,
    request,
    policy,
    now,
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => kid,
  });
  const installed = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
    productId: setup.scope.productId,
    certificate: token,
  });
  expect(installed.status).toBe(201);
  const list = await signRevocationList(root, {
    product: setup.scope.productId,
    previousSeq: null,
    revoked: [{ kid, at: now }],
    now,
  });
  const uploaded = await harness.request(setup.owner, "POST", `${setup.path}/revocations`, { revocation: list.token });
  expect([uploaded.status, uploaded.text]).toEqual([200, uploaded.text]);
  const [row] = await harness.db.select().from(distributionIssuers).where(eq(distributionIssuers.kid, kid));
  expect(row?.status).toBe("revoked");
  const brand = await harness.request(setup.owner, "POST", "/v1/distribution/brands", {
    productId: setup.scope.productId,
    name: "Example",
    brand: { productName: "Example Platform" },
    assets: { favicon: { data: Buffer.from(FAVICON).toString("base64") } },
  });
  expect(brand.status).toBe(201);
  const signed = await harness.request(
    setup.owner,
    "POST",
    `/v1/distribution/brands/${(brand.json as { id: string }).id}/sign`,
    {},
  );
  expect(signed.json).toMatchObject({ code: "distribution_issuer_missing" });
  const dropped = await signRevocationList(root, {
    product: setup.scope.productId,
    previousSeq: list.seq,
    revoked: [],
    now: now + 1,
  });
  expect(
    (await harness.request(setup.owner, "POST", `${setup.path}/revocations`, { revocation: dropped.token })).json,
  ).toMatchObject({
    code: "revocation_regression",
  });
});

test("an uploaded list that revokes the active issuer of a tenant reseller is refused and changes nothing", async () => {
  const setup = await withLicense(harness);
  const root = await toChain(harness, setup);
  const tenant = await withReseller(harness, setup.scope, { topology: "tenant" });
  const issuer = await certifyResellerIssuer(harness, tenant, { root });
  const now = nowSeconds(harness);
  const list = await signRevocationList(root, {
    product: setup.scope.productId,
    previousSeq: null,
    revoked: [{ kid: issuer.kid, at: now }],
    now,
  });
  const uploaded = await harness.request(setup.owner, "POST", `${setup.path}/revocations`, { revocation: list.token });
  expect([uploaded.status, uploaded.json]).toMatchObject([409, { code: "certificate_missing" }]);
  const [row] = await harness.db.select().from(resellerIssuers).where(eq(resellerIssuers.kid, issuer.kid));
  expect(row?.status).toBe("active");
  expect(await currentRevocation(harness.db, setup.scope)).toBeNull();
  const signer = await harness.db.transaction((tx) => activeSigner(harness.deps, tx, setup.scope, tenant.reseller.id));
  expect(signer.kid).toBe(issuer.kid);
});
