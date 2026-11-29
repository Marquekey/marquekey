import { expect, test } from "bun:test";
import { rootDistributionIssuers, rootKeys } from "@marquekey/db/root";
import { numericDate } from "@marquekey/platform/time";
import {
  brandBundleOf,
  keyThumbprintOf,
  newRootKey,
  readBrandDocument,
  readDistributionCertificate,
  rootFileOf,
} from "@marquekey/root-signing";
import { eq } from "drizzle-orm";
import { rootHarness } from "../../infra/testing.ts";

const harness = rootHarness("root_distribution");
const PRODUCT = "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const VENDOR = "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const TERMS = { days: 1_095, graceDays: 30 };

interface Issuer {
  kid: string;
  rootKid: string;
  certificate: string;
  isActive: boolean;
  isRevoked: boolean;
}

async function imported() {
  const owner = await harness.owner();
  const root = await newRootKey("live");
  const file = await rootFileOf({
    vendor: VENDOR,
    product: PRODUCT,
    root,
    revocation: null,
    subs: [],
    subKeys: new Map(),
  });
  const response = await harness.request<{ kid: string }>(owner, "POST", "/v1/root-keys", { file });
  expect(response.status).toBe(201);
  return { owner, root, rootKid: response.json.kid };
}

async function newIssuer(setup: Awaited<ReturnType<typeof imported>>) {
  const created = await harness.request<Issuer>(setup.owner, "POST", "/v1/distribution-issuers", {
    rootKid: setup.rootKid,
    ...TERMS,
  });
  expect(created.status).toBe(201);
  return created.json;
}

function brandRequest(kid: string, exp: number) {
  return { kid, product: PRODUCT, mode: "live", sub: "dbr_1", ver: 2, brand: { name: "Acme" }, assets: [], exp };
}

test("a distribution issuer gets a certificate only with brand.sign, on the root's list of issuers", async () => {
  const setup = await imported();
  const issuer = await newIssuer(setup);
  expect(issuer.kid.startsWith("dis_")).toBe(true);
  const claims = await readDistributionCertificate(issuer.certificate, {
    product: PRODUCT,
    publicKey: setup.root.publicKey,
  });
  expect(claims).toMatchObject({ sub: issuer.kid, cap: ["brand.sign"], features: [], limits: {}, mac: 1 });
  expect(claims.mdl).toBe(1_095 * 86_400);
  const [stored] = await harness.deps.db
    .select({ publicKey: rootDistributionIssuers.publicKey })
    .from(rootDistributionIssuers)
    .where(eq(rootDistributionIssuers.kid, issuer.kid));
  expect(stored?.publicKey).toBe(claims.cnf.jwk.pub);
  expect(claims.cnf.jwk.alg).toBe("mldsa65-ed25519");
  const [root] = await harness.deps.db
    .select({ subKeys: rootKeys.subKeys })
    .from(rootKeys)
    .where(eq(rootKeys.kid, setup.rootKid));
  expect(root?.subKeys[issuer.kid]).toBe(await keyThumbprintOf(claims.cnf.jwk.pub));
  harness.clock.now = new Date(harness.clock.now.getTime() + 60_000);
  const second = await newIssuer(setup);
  const listed = await harness.request<Issuer[]>(setup.owner, "GET", "/v1/distribution-issuers");
  expect(listed.json.map(({ kid, isActive }) => [kid, isActive])).toEqual([
    [second.kid, true],
    [issuer.kid, false],
  ]);
  const roots = await harness.request<{ subs: string[] }[]>(setup.owner, "GET", "/v1/root-keys");
  expect(roots.json[0]?.subs).toEqual(expect.arrayContaining([issuer.kid, second.kid]));
});

test("it signs a brand request of its product that verifies", async () => {
  const setup = await imported();
  const issuer = await newIssuer(setup);
  const now = numericDate(harness.clock.now);
  const exp = now + 86_400;
  const signed = await harness.request<{ token: string }>(setup.owner, "POST", "/v1/distribution-issuers/sign", {
    request: brandRequest(issuer.kid, exp),
  });
  expect(signed.status).toBe(200);
  const certificate = await readDistributionCertificate(issuer.certificate, {
    product: PRODUCT,
    publicKey: setup.root.publicKey,
  });
  const claims = await readBrandDocument(signed.json.token, { jwk: certificate.cnf.jwk });
  expect(claims).toMatchObject({ iss: issuer.kid, aud: PRODUCT, mod: "live", sub: "dbr_1", ver: 2, exp });
  expect(brandBundleOf(issuer.certificate, signed.json.token).split("~")).toHaveLength(3);
});

test("a request of another product, of an unknown issuer or past the certificate is refused", async () => {
  const setup = await imported();
  const issuer = await newIssuer(setup);
  const exp = numericDate(harness.clock.now) + 86_400;
  const certificate = await readDistributionCertificate(issuer.certificate, {
    product: PRODUCT,
    publicKey: setup.root.publicKey,
  });
  const bad = [
    { ...brandRequest(issuer.kid, exp), product: "prod_other" },
    { ...brandRequest(issuer.kid, exp), mode: "test" },
    brandRequest("dis_unknown", exp),
    brandRequest(issuer.kid, certificate.exp + 1),
    brandRequest(issuer.kid, numericDate(harness.clock.now) - 1),
  ];
  for (const request of bad) {
    const refused = await harness.request(setup.owner, "POST", "/v1/distribution-issuers/sign", { request });
    expect(refused.json).toMatchObject({ code: "invalid_request" });
  }
});

test("a replaced or revoked distribution issuer no longer signs and the list shows it inactive", async () => {
  const setup = await imported();
  const replaced = await newIssuer(setup);
  harness.clock.now = new Date(harness.clock.now.getTime() + 60_000);
  const newest = await newIssuer(setup);
  const exp = numericDate(harness.clock.now) + 86_400;
  const sign = (kid: string) =>
    harness.request(setup.owner, "POST", "/v1/distribution-issuers/sign", { request: brandRequest(kid, exp) });
  const fromReplaced = await sign(replaced.kid);
  expect(fromReplaced.status).toBe(400);
  expect(fromReplaced.json).toMatchObject({ code: "invalid_request" });
  const revoked = await harness.request(setup.owner, "POST", "/v1/revocations", {
    rootKid: setup.rootKid,
    kids: [newest.kid],
  });
  expect(revoked.status).toBe(201);
  const fromRevoked = await sign(newest.kid);
  expect(fromRevoked.status).toBe(400);
  expect(fromRevoked.json).toMatchObject({ code: "invalid_request" });
  const listed = await harness.request<Issuer[]>(setup.owner, "GET", "/v1/distribution-issuers");
  const ofRoot = listed.json.filter((issuer) => issuer.rootKid === setup.rootKid);
  expect(ofRoot.map(({ kid, isActive, isRevoked }) => [kid, isActive, isRevoked])).toEqual([
    [newest.kid, false, true],
    [replaced.kid, false, false],
  ]);
});

test("each signed brand is recorded in the signatures of its root", async () => {
  const setup = await imported();
  const issuer = await newIssuer(setup);
  const exp = numericDate(harness.clock.now) + 86_400;
  const signed = await harness.request(setup.owner, "POST", "/v1/distribution-issuers/sign", {
    request: brandRequest(issuer.kid, exp),
  });
  expect(signed.status).toBe(200);
  const signatures = await harness.request<{ typ: string; subject: string }[]>(
    setup.owner,
    "GET",
    `/v1/signatures?rootKid=${setup.rootKid}`,
  );
  expect(signatures.json.map(({ typ, subject }) => [typ, subject])).toContainEqual(["brand+jwt", "dbr_1"]);
});

test("the routes need the owner", async () => {
  expect((await harness.request(null, "GET", "/v1/distribution-issuers")).json).toMatchObject({
    code: "unauthenticated",
  });
});
