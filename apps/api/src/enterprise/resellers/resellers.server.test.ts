import { beforeAll, expect, test } from "bun:test";
import { type ProductPackageV1, productPackageV1Schema } from "@marquekey/contracts/public";
import { productFeatures } from "@marquekey/db/catalog";
import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuers, resellerMembers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { invitations } from "@marquekey/db/invitations";
import { notificationEvents } from "@marquekey/db/notifications";
import { productModes } from "@marquekey/db/products";
import { resellerExchange } from "@marquekey/db/reseller-exchange";
import { resellers } from "@marquekey/db/resellers";
import { makeProductFeature } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { issuerCertificates, roots } from "@marquekey/db/trust";
import { verifyBundle } from "@marquekey/format/verify";
import { newId } from "@marquekey/platform/ids";
import { hashSecret } from "@marquekey/platform/secrets";
import { addDays, addHours, numericDate } from "@marquekey/platform/time";
import { generateKeyPair, issuerRequestFor } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { activationFixtures, newInstance } from "../../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { type Harness, type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { type LicenseSetup, withLicense } from "../../licenses/testing/licenses.fixtures.ts";
import { fanOutPendingEvents } from "../../notification-deliveries/notification-deliveries.fanout.ts";
import { syncAllExchanges } from "../../reseller-exchange/reseller-exchange.service.ts";
import { backupOf, type Change } from "../../trust/testing/trust.fixtures.ts";
import { renewDueCertificates } from "../../trust/trust.renewal.ts";
import { activeSigner } from "../../trust/trust.sign.ts";
import { checkResellerCertificates } from "./resellers.renewal.ts";

const VENDOR_URL = "https://licenses.vendor.test";

const vendorServer = useHarness("resellers_server_vendor", undefined, { publicUrl: VENDOR_URL });
const resellerServer = useHarness("resellers_server_reseller", undefined, {
  publicUrl: "https://licenses.partner.test",
});
const fixtures = activationFixtures(resellerServer);
let seeds = 0;

beforeAll(() => {
  resellerServer.deps.outbound = {
    ...resellerServer.deps.outbound,
    fetch: (input, init) => {
      vendorServer.clock.set(resellerServer.clock.now());
      return vendorServer.app.request(String(input), {
        headers: new Headers(init?.headers ?? {}),
      }) as Promise<Response>;
    },
    allowsPlainHttp: () => false,
  };
});

type PackageFile = ProductPackageV1;

interface ResellerCreated {
  id: string;
  status: string;
  exchangeToken: string | null;
}

interface CertificateView {
  kid: string;
  certificate: string;
  exp: string;
  resellerId: string;
}

async function partnerOwner(): Promise<TestPrincipal> {
  const ctx = fixtureContextOf(resellerServer, "partner", { mode: "test" });
  await makeVendor(ctx);
  return { vendorId: ctx.tenant.vendorId, mode: "test", resellerId: null };
}

async function createServerReseller(setup: LicenseSetup, ceiling: Record<string, unknown>) {
  seeds += 1;
  const created = await vendorServer.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `own-server-${seeds}`,
    name: `Own server ${seeds}`,
    topology: "server",
    contactEmail: `ops${seeds}@partner.example`,
    ceiling,
  });
  expect(created.status).toBe(201);
  return created.json as ResellerCreated;
}

async function downloadPackage(setup: LicenseSetup) {
  const response = await vendorServer.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/package`);
  expect(response.status).toBe(200);
  return productPackageV1Schema.parse(response.json);
}

async function importPackage(owner: TestPrincipal, file: PackageFile) {
  return resellerServer.request(owner, "POST", "/v1/products/import-package", file);
}

async function rotateOnPartner(owner: TestPrincipal, productId: string) {
  const change = await resellerServer.request(owner, "POST", `/v1/products/${productId}/modes/test/issuers/rotate`);
  expect(change.status).toBe(200);
  return change.json as Change;
}

async function uploadRequest(setup: LicenseSetup, resellerId: string, request: string | null) {
  return vendorServer.request(setup.owner, "POST", `/v1/resellers/${resellerId}/csr`, { request });
}

async function linked(ceiling: Record<string, unknown> = { features: ["*"], limits: {} }) {
  const setup = await withLicense(vendorServer);
  const reseller = await createServerReseller(setup, ceiling);
  const owner = await partnerOwner();
  const file = await downloadPackage(setup);
  const imported = await importPackage(owner, file);
  expect([imported.status, imported.status === 200 ? "" : imported.text]).toEqual([200, ""]);
  return { setup, reseller, owner, file, productId: setup.scope.productId };
}

async function certified(ceiling?: Record<string, unknown>) {
  const link = await linked(ceiling);
  const change = await rotateOnPartner(link.owner, link.productId);
  const signed = await uploadRequest(link.setup, link.reseller.id, change.request);
  expect([signed.status, signed.status === 200 ? "" : signed.text]).toEqual([200, ""]);
  return { ...link, kid: change.issuer.kid };
}

async function configureExchange(owner: TestPrincipal, productId: string, token: string | null) {
  const response = await resellerServer.request(owner, "PUT", `/v1/products/${productId}/reseller-exchange`, {
    url: VENDOR_URL,
    token,
  });
  expect(response.status).toBe(200);
}

async function productFeatureOnPartner(owner: TestPrincipal, productId: string, key: string) {
  const ctx = fixtureContextOf(resellerServer, "partner-feature", {
    vendorId: owner.vendorId,
    productId,
    mode: "test",
  });
  await makeProductFeature(ctx, { key });
}

async function sellOn(harness: Harness, owner: TestPrincipal, productId: string, features: string[]) {
  seeds += 1;
  const plan = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: `plan-${seeds}`,
    name: "Partner plan",
    features,
    limits: {},
    maxActivations: 3,
  });
  const customer = await harness.request(owner, "POST", "/v1/customers", { name: `Customer ${seeds}` });
  expect([plan.status, customer.status]).toEqual([201, 201]);
  return harness.request(owner, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
}

test("a package imported into a second server issues documents that verify with the root of the vendor", async () => {
  const { setup, reseller, owner, file, productId, kid } = await certified({ features: ["reports"], limits: {} });
  expect(reseller.exchangeToken).toMatch(/^mk_rsx_/);
  const [stored] = await vendorServer.db.select().from(resellers).where(eq(resellers.id, reseller.id));
  expect(stored).toMatchObject({
    exchangeTokenHash: hashSecret(reseller.exchangeToken ?? ""),
    status: "active",
  });
  const product = await resellerServer.request(owner, "GET", `/v1/products/${productId}`);
  expect(product.json).toMatchObject({
    id: productId,
    modes: expect.arrayContaining([expect.objectContaining({ mode: "test", trustMode: "chain", hasRoot: true })]),
  });
  const [root] = await resellerServer.db.select().from(roots).where(eq(roots.productId, productId));
  expect(root).toMatchObject({ custody: "root_app", privateKeyEnc: null, publicKey: file.roots[0]?.publicKey });

  const download = await vendorServer.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  expect(download.json).toMatchObject({ kid, resellerId: reseller.id });
  const installed = await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/certificate`, {
    certificate: (download.json as CertificateView).certificate,
  });
  expect([installed.status, installed.status === 200 ? "" : installed.text]).toEqual([200, ""]);

  const sold = await sellOn(resellerServer, owner, productId, ["reports"]);
  expect([sold.status, sold.status === 201 ? "" : sold.text]).toEqual([201, ""]);
  const { licenseKey } = sold.json as { licenseKey: string };
  const instance = await newInstance();
  const licensed = {
    scope: { vendorId: owner.vendorId, productId, mode: "test" as const },
    licenseKey,
  } as Parameters<typeof fixtures.activationRequest>[0];
  const request = await fixtures.activationRequest(licensed, instance);
  const activated = await resellerServer.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect([activated.status, activated.status === 201 ? "" : activated.text]).toEqual([201, ""]);
  const verified = await verifyBundle((activated.json as { bundle: string }).bundle, {
    product: productId,
    roots: [setup.publicKey],
    instance: instance.jkt,
    now: numericDate(resellerServer.clock.now()),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect(verified.state.result).toBe("valid");
  expect(verified.license.iss).toBe(kid);
});

test("the package of GET /v1/products/{id}/package parses with productPackage.v1 and the contract describes every field", async () => {
  const setup = await withLicense(vendorServer);
  const response = await vendorServer.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/package`);
  expect(response.status).toBe(200);
  const parsed = productPackageV1Schema.safeParse(response.json);
  expect(parsed.error).toBeUndefined();
  expect(parsed.data).toEqual(response.json as ProductPackageV1);
});

test("a package with more roots than the format allows is refused with root_limit_reached, not a server error", async () => {
  const setup = await withLicense(vendorServer);
  const now = vendorServer.clock.now();
  for (let index = 0; index < 8; index += 1) {
    const pair = await generateKeyPair();
    await vendorServer.db.insert(roots).values({
      ...setup.scope,
      id: newId("root_", now),
      publicKey: `mk_pub_test_${pair.jwk.pub}`,
      status: "retired",
      custody: "root_app",
      certificatesUntil: addDays(now, 30),
    });
  }
  const response = await vendorServer.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/package`);
  expect([response.status, response.json]).toMatchObject([409, { code: "root_limit_reached" }]);
});

test("the certificate carries the ceiling of the vendor and report.sign, and the reseller cannot pass it", async () => {
  const { setup, reseller, owner, productId } = await certified({ features: ["reports"], limits: {}, mac: 5 });
  await productFeatureOnPartner(owner, productId, "exports");
  const view = await vendorServer.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  const claims = JSON.parse(
    Buffer.from((view.json as CertificateView).certificate.split(".")[1] ?? "", "base64url").toString(),
  ) as { cap: string[]; features: string[]; mac: number };
  expect(claims).toMatchObject({ cap: ["license.issue", "report.sign"], features: ["reports"], mac: 5 });
  const { kid, certificate } = view.json as CertificateView;
  const signed = await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/certificate`, { certificate });
  expect(signed.status).toBe(200);
  const outside = await resellerServer.request(owner, "POST", "/v1/plans", {
    productId,
    slug: "outside",
    name: "Outside the ceiling",
    features: ["exports"],
    limits: {},
    maxActivations: 3,
  });
  expect(outside.json).toMatchObject({ code: "exceeds_issuer_certificate" });
});

test("the catalog of an imported product is read-only and a newer package updates it", async () => {
  const { setup, owner, file, productId } = await linked();
  const refused = await resellerServer.request(owner, "POST", `/v1/products/${productId}/features`, {
    code: "local",
  });
  expect(refused.json).toMatchObject({ code: "catalog_read_only" });
  const [feature] = await resellerServer.db
    .select()
    .from(productFeatures)
    .where(and(eq(productFeatures.productId, productId), eq(productFeatures.key, "reports")));
  const archive = await resellerServer.request(owner, "POST", `/v1/features/${feature?.id}/archive`);
  expect(archive.json).toMatchObject({ code: "catalog_read_only" });
  const catalogImport = await resellerServer.request(owner, "PUT", `/v1/products/${productId}/catalog`, {
    v: 1,
    features: [],
    limits: [],
  });
  expect(catalogImport.json).toMatchObject({ code: "catalog_read_only" });

  const added = await vendorServer.request(setup.owner, "POST", `/v1/products/${productId}/features`, {
    code: "exports",
  });
  expect(added.status).toBe(201);
  vendorServer.clock.advance(1000);
  const newer = await downloadPackage(setup);
  expect(newer.generatedAt > file.generatedAt).toBe(true);
  const updated = await importPackage(owner, newer);
  expect(updated.status).toBe(200);
  const features = await resellerServer.db
    .select({ key: productFeatures.key })
    .from(productFeatures)
    .where(eq(productFeatures.productId, productId));
  expect(features.map((row) => row.key)).toContain("exports");
  expect((await importPackage(owner, file)).json).toMatchObject({ code: "package_outdated" });
  expect((await importPackage(owner, newer)).status).toBe(200);
});

test("a package keeps the local plans of a feature the vendor archives", async () => {
  const { setup, owner, productId } = await linked();
  await sellOn(resellerServer, owner, productId, ["reports"]);
  await vendorServer.db
    .update(productFeatures)
    .set({ archivedAt: vendorServer.clock.now() })
    .where(and(eq(productFeatures.productId, productId), eq(productFeatures.key, "reports")));
  vendorServer.clock.advance(1000);
  expect((await importPackage(owner, await downloadPackage(setup))).status).toBe(200);
});

test("a package with a root of another mode or a forged revocation list is refused", async () => {
  const { owner, file } = await linked();
  const otherMode = {
    ...file,
    roots: [{ ...file.roots[0], publicKey: (file.roots[0]?.publicKey ?? "").replace("mk_pub_test_", "mk_pub_live_") }],
  } as PackageFile;
  expect((await importPackage(owner, otherMode)).json).toMatchObject({ code: "package_invalid" });
  const forged = { ...file, roots: [{ ...file.roots[0], revocation: "a.b.c" }] } as PackageFile;
  expect((await importPackage(owner, forged)).json).toMatchObject({ code: "package_invalid" });
});

test("importing a package into a product with its own root is refused", async () => {
  const { setup } = await certified();
  const local = await withLicense(resellerServer);
  const file = await downloadPackage(setup);
  const response = await importPackage(local.owner, {
    ...file,
    productId: local.scope.productId as PackageFile["productId"],
  });
  expect(response.json).toMatchObject({ code: "package_invalid" });
});

test("a live package needs the dashboard in live mode", async () => {
  const { owner, file } = await linked();
  const response = await importPackage(owner, { ...file, mode: "live" } as PackageFile);
  expect(response.json).toMatchObject({ code: "mode_mismatch" });
});

test("the reseller server brings its renewed certificate with the exchange token, once per run", async () => {
  const { setup, reseller, owner, productId, kid } = await certified();
  await configureExchange(owner, productId, reseller.exchangeToken);
  await syncAllExchanges(resellerServer.deps);
  const [exchange] = await resellerServer.db
    .select()
    .from(resellerExchange)
    .where(eq(resellerExchange.productId, productId));
  expect(exchange).toMatchObject({ remoteResellerId: reseller.id, lastError: null });
  expect(exchange?.tokenEnc).not.toContain("mk_rsx_");
  const certificates = () =>
    resellerServer.db.select().from(issuerCertificates).where(eq(issuerCertificates.productId, productId));
  expect(await certificates()).toHaveLength(1);
  const [firstKey] = await certificates();
  expect(firstKey?.kid).toBe(kid);

  await syncAllExchanges(resellerServer.deps);
  expect(await certificates()).toHaveLength(1);

  vendorServer.clock.set(addDays(firstKey?.exp ?? vendorServer.clock.now(), -10));
  await checkResellerCertificates(vendorServer.deps);
  const renewed = await vendorServer.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "reseller.certificate_renewed")));
  expect(renewed).toHaveLength(1);
  resellerServer.clock.set(vendorServer.clock.now());
  const manual = await resellerServer.request(owner, "POST", `/v1/products/${productId}/reseller-exchange/sync`);
  expect(manual.json).toMatchObject({ installed: true, lastError: null, resellerId: reseller.id });
  const after = await certificates();
  expect(after).toHaveLength(2);
  expect(Math.max(...after.map((row) => row.exp.getTime()))).toBeGreaterThan(firstKey?.exp.getTime() ?? 0);
});

test("in chain mode the owner is told the certificate of a server reseller expires and the reseller server warns its own owner", async () => {
  const { setup, reseller, owner, productId } = await certified();
  await configureExchange(owner, productId, reseller.exchangeToken);
  await syncAllExchanges(resellerServer.deps);
  await vendorServer.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, productId), eq(productModes.mode, "test")));
  const [issuer] = await vendorServer.db
    .select()
    .from(resellerIssuers)
    .where(eq(resellerIssuers.resellerId, reseller.id));
  const near = addDays(issuer?.exp ?? vendorServer.clock.now(), -5);
  vendorServer.clock.set(near);
  await checkResellerCertificates(vendorServer.deps);
  await fanOutPendingEvents(vendorServer.deps);
  const inbox = await vendorServer.request(setup.owner, "GET", "/v1/notifications");
  const vendorSide = (inbox.json as { data: { type: string; title: string; text: string }[] }).data.filter(
    (item) => item.type === "certificate.expiring",
  );
  const [row] = await vendorServer.db.select().from(resellers).where(eq(resellers.id, reseller.id));
  expect(vendorSide.map((item) => item.title)).toEqual([`The certificate of reseller ${row?.name} expires in 5 days`]);
  expect(vendorSide[0]?.text).toContain("Sign its renewal in the root app");
  const resellerSide = await vendorServer.db
    .select()
    .from(notificationEvents)
    .where(eq(notificationEvents.resellerId, reseller.id));
  expect(resellerSide).toEqual([]);
  resellerServer.clock.set(near);
  await renewDueCertificates(resellerServer.deps);
  const partnerSide = await resellerServer.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "certificate.expiring")));
  expect(partnerSide.map((row) => (row.data as { kind: string }).kind)).toEqual(["issuer"]);
});

test("a regenerated exchange token invalidates the previous one", async () => {
  const { setup, reseller, kid } = await certified();
  const read = (token: string | null) =>
    vendorServer.app.request(`${VENDOR_URL}/v1/reseller-exchange/certificate`, {
      headers: { authorization: `Bearer ${token}` },
    });
  const first = await read(reseller.exchangeToken);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ kid, resellerId: reseller.id });
  const fresh = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/exchange-token`);
  expect(fresh.status).toBe(200);
  const { exchangeToken } = fresh.json as { exchangeToken: string };
  expect((await read(reseller.exchangeToken)).status).toBe(401);
  expect((await read(exchangeToken)).status).toBe(200);
  expect((await read("mk_sk_other")).status).toBe(401);
});

async function issuersOn(resellerId: string) {
  return vendorServer.db
    .select({ kid: resellerIssuers.kid, status: resellerIssuers.status, exp: resellerIssuers.exp })
    .from(resellerIssuers)
    .where(eq(resellerIssuers.resellerId, resellerId))
    .orderBy(resellerIssuers.kid);
}

test("a suspended or ended server reseller gets no certificate until the owner resumes it", async () => {
  const { setup, reseller, owner, kid } = await certified();
  const renewal = (await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/renew`)).json as Change;
  const before = await issuersOn(reseller.id);
  const suspended = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/suspend`);
  expect(suspended.json).toMatchObject({ status: "suspended" });
  const renewed = await uploadRequest(setup, reseller.id, renewal.request);
  expect([renewed.status, renewed.json]).toMatchObject([409, { code: "reseller_inactive" }]);
  const rotated = await rotateOnPartner(owner, setup.scope.productId);
  const minted = await uploadRequest(setup, reseller.id, rotated.request);
  expect([minted.status, minted.json]).toMatchObject([409, { code: "reseller_inactive" }]);
  expect(await issuersOn(reseller.id)).toEqual(before);
  expect((await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/resume`)).status).toBe(200);
  expect((await uploadRequest(setup, reseller.id, renewal.request)).status).toBe(200);
  expect((await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/end`)).status).toBe(200);
  const ended = await uploadRequest(setup, reseller.id, renewal.request);
  expect([ended.status, ended.json]).toMatchObject([409, { code: "reseller_inactive" }]);
});

test("the exchange token reads the certificate and never certifies a key", async () => {
  const { setup, reseller, owner, kid } = await certified();
  const before = await issuersOn(reseller.id);
  const auth = { authorization: `Bearer ${reseller.exchangeToken}` };
  const renewal = (await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/renew`)).json as Change;
  const rotated = await rotateOnPartner(owner, setup.scope.productId);
  for (const request of [renewal.request, rotated.request]) {
    const response = await vendorServer.app.request(`${VENDOR_URL}/v1/reseller-exchange/certificate-request`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ request }),
    });
    expect(response.status).toBe(404);
  }
  expect(await issuersOn(reseller.id)).toEqual(before);
  const read = await vendorServer.app.request(`${VENDOR_URL}/v1/reseller-exchange/certificate`, { headers: auth });
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({ kid, resellerId: reseller.id });
});

test("regenerating the exchange token needs a recent confirmation of the owner", async () => {
  const { setup, reseller } = await certified();
  const stale = { ...setup.owner, authenticatedAt: addHours(vendorServer.clock.now(), -2) };
  const refused = await vendorServer.request(stale, "POST", `/v1/resellers/${reseller.id}/exchange-token`);
  expect([refused.status, refused.json]).toMatchObject([403, { code: "reauth_required" }]);
  const [row] = await vendorServer.db.select().from(resellers).where(eq(resellers.id, reseller.id));
  expect(row?.exchangeTokenHash).toBe(hashSecret(reseller.exchangeToken ?? ""));
});

test("only the owner regenerates the exchange token, an admin with a recent confirmation does not", async () => {
  const { setup, reseller } = await certified();
  for (const role of ["admin", "developer"] as const) {
    const refused = await vendorServer.request(
      { ...setup.owner, role },
      "POST",
      `/v1/resellers/${reseller.id}/exchange-token`,
    );
    expect(refused.status).toBe(403);
  }
  const [row] = await vendorServer.db.select().from(resellers).where(eq(resellers.id, reseller.id));
  expect(row?.exchangeTokenHash).toBe(hashSecret(reseller.exchangeToken ?? ""));
  const fresh = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/exchange-token`);
  expect(fresh.status).toBe(200);
});

test("a failed exchange leaves the certificate in place and records why", async () => {
  const { setup, reseller, owner, productId } = await certified();
  await configureExchange(owner, productId, reseller.exchangeToken);
  await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/exchange-token`);
  const response = await resellerServer.request(owner, "POST", `/v1/products/${productId}/reseller-exchange/sync`);
  expect(response.json).toMatchObject({ installed: false, lastError: "http_401" });
});

test("a request cannot take the issuer id of the vendor or of another reseller", async () => {
  const { setup, reseller, owner, kid } = await certified();
  const other = await createServerReseller(setup, { features: ["*"], limits: {} });
  const renew = await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/renew`);
  const taken = await uploadRequest(setup, other.id, (renew.json as Change).request);
  expect(taken.json).toMatchObject({ code: "issuer_sub_taken" });
  expect(await uploadRequest(setup, reseller.id, (renew.json as Change).request)).toMatchObject({ status: 200 });
});

test("a request cannot take the issuer id of a distribution issuer of the vendor", async () => {
  const { setup, reseller } = await linked();
  const kid = newId("dis_", vendorServer.clock.now());
  const distribution = await generateKeyPair();
  await vendorServer.db
    .insert(distributionIssuers)
    .values({ ...setup.scope, kid, publicKey: distribution.jwk.pub, custody: "root_app" });
  const pair = await generateKeyPair();
  const request = await issuerRequestFor({
    key: { jwk: pair.jwk, signingKey: pair.signingKey },
    product: setup.scope.productId,
    mode: "test",
    sub: kid,
    want: { cap: ["license.issue"], features: ["*"], limits: {}, mdl: 0, mac: 0 },
    now: numericDate(vendorServer.clock.now()),
  });
  const taken = await uploadRequest(setup, reseller.id, request);
  expect([taken.status, taken.json]).toMatchObject([409, { code: "issuer_sub_taken" }]);
  expect(await issuersOn(reseller.id)).toEqual([]);
});

test("another vendor reaches neither the package nor the server routes of a reseller", async () => {
  const { setup, reseller, kid } = await certified();
  const other = await withLicense(vendorServer);
  const paths = [
    ["GET", `/v1/products/${setup.scope.productId}/package`],
    ["GET", `/v1/resellers/${reseller.id}/certificate`],
    ["POST", `/v1/resellers/${reseller.id}/exchange-token`],
  ] as const;
  for (const [method, path] of paths) {
    expect((await vendorServer.request(other.owner, method, path)).status).toBe(404);
  }
  const uploaded = await vendorServer.request(other.owner, "POST", `/v1/resellers/${reseller.id}/csr`, {
    request: kid,
  });
  expect(uploaded.status).toBe(404);
});

test("a tenant reseller has no server flow and has no exchange token", async () => {
  const setup = await withLicense(vendorServer);
  seeds += 1;
  const created = await vendorServer.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `tenant-${seeds}`,
    name: "Tenant",
    topology: "tenant",
    contactEmail: "ops@tenant.example",
    ceiling: { features: ["*"], limits: {} },
  });
  const { id, exchangeToken } = created.json as ResellerCreated;
  expect(exchangeToken).toBeNull();
  expect((await uploadRequest(setup, id, "a.b.c")).json).toMatchObject({ code: "invalid_request" });
  expect((await vendorServer.request(setup.owner, "POST", `/v1/resellers/${id}/exchange-token`)).status).toBe(400);
});

test("a server reseller takes no members nor invitations in the server of the vendor", async () => {
  const setup = await withLicense(vendorServer);
  const { id } = await createServerReseller(setup, { features: ["*"], limits: {} });
  const outsider = await vendorServer.createUser({ vendorId: `ven_${"1".repeat(26)}`, role: "viewer" });
  const member = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${id}/members`, {
    email: outsider.email,
    role: "reseller_admin",
  });
  expect([member.status, (member.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  const invited = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${id}/invitations`, {
    email: "admin@partner.example",
    role: "reseller_admin",
  });
  expect([invited.status, (invited.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  expect(await vendorServer.db.select().from(resellerMembers).where(eq(resellerMembers.resellerId, id))).toEqual([]);
  expect(await vendorServer.db.select().from(invitations).where(eq(invitations.resellerId, id))).toEqual([]);
});

test("revoking the issuer of a server reseller tells how far the revocation reaches", async () => {
  const { setup, reseller, kid } = await certified();
  const revoked = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/issuers/${kid}/revoke`);
  expect(revoked.status).toBe(200);
  const body = revoked.json as { reachUntil: string; revokedKid: string };
  expect(body.revokedKid).toBe(kid);
  expect(Date.parse(body.reachUntil)).toBeGreaterThan(vendorServer.clock.now().getTime());
  const missing = await vendorServer.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  expect(missing.json).toMatchObject({ code: "reseller_certificate_missing" });
});

test("the owner revokes the issuer of a suspended or ended server reseller", async () => {
  for (const action of ["suspend", "end"]) {
    const { setup, reseller, kid } = await certified();
    const changed = await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/${action}`);
    expect(changed.status).toBe(200);
    const path = `/v1/resellers/${reseller.id}/issuers/${kid}/revoke`;
    const revoked = await vendorServer.request(setup.owner, "POST", path);
    expect([revoked.status, revoked.json]).toMatchObject([200, { revokedKid: kid }]);
    expect((await issuersOn(reseller.id)).find((row) => row.kid === kid)?.status).toBe("revoked");
  }
});

test("a package with the revocation of the active issuer stops it on the reseller server", async () => {
  const { setup, reseller, owner, productId, kid } = await certified();
  const download = await vendorServer.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/certificate`, {
    certificate: (download.json as CertificateView).certificate,
  });
  await vendorServer.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/issuers/${kid}/revoke`);
  vendorServer.clock.advance(1000);
  expect((await importPackage(owner, await downloadPackage(setup))).status).toBe(200);
  const [mode] = await resellerServer.db.select().from(productModes).where(eq(productModes.productId, productId));
  expect(mode?.activeIssuerKid).toBeNull();
  const sold = await sellOn(resellerServer, owner, productId, ["reports"]);
  const { licenseKey } = sold.json as { licenseKey: string };
  const licensed = {
    scope: { vendorId: owner.vendorId, productId, mode: "test" as const },
    licenseKey,
  } as Parameters<typeof fixtures.activationRequest>[0];
  const request = await fixtures.activationRequest(licensed, await newInstance());
  const refused = await resellerServer.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(refused.json).toMatchObject({ code: "issuer_unavailable" });
});

test("in chain mode the request waits for the root app and the certificate is installed by the vendor", async () => {
  const setup = await withLicense(vendorServer);
  const reseller = await createServerReseller(setup, { features: ["*"], limits: {} });
  const owner = await partnerOwner();
  const { file } = await backupOf(vendorServer, setup);
  const moved = await vendorServer.request(setup.owner, "POST", `${setup.path}/root/chain`, { file });
  expect(moved.status).toBe(200);
  const imported = await importPackage(owner, await downloadPackage(setup));
  expect(imported.status).toBe(200);
  const change = await rotateOnPartner(owner, setup.scope.productId);
  const uploaded = await uploadRequest(setup, reseller.id, change.request);
  expect(uploaded.json).toMatchObject({ issuer: { status: "pending" }, request: change.request });
  const missing = await vendorServer.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  expect(missing.json).toMatchObject({ code: "reseller_certificate_missing" });
});

test("without the capability the package and new requests close; a renewal and the certificate stay open", async () => {
  const { setup, reseller, owner, kid } = await certified();
  const issuer = await startMarquekeyIssuer(vendorServer.clock.now);
  const deps: Deps = { ...vendorServer.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = vendorServer.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const packaged = await app.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/package`);
  expect(packaged.json).toMatchObject({ code: "feature_not_licensed" });
  const download = await app.request(setup.owner, "GET", `/v1/resellers/${reseller.id}/certificate`);
  expect(download.status).toBe(200);
  const rotated = await rotateOnPartner(owner, setup.scope.productId);
  const fresh = await app.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/csr`, {
    request: rotated.request,
  });
  expect(fresh.json).toMatchObject({ code: "feature_not_licensed" });
  const renew = await resellerServer.request(owner, "POST", `/v1/issuers/${kid}/renew`);
  const renewed = await app.request(setup.owner, "POST", `/v1/resellers/${reseller.id}/csr`, {
    request: (renew.json as Change).request,
  });
  expect(renewed.status).toBe(200);
  await issuer.close();
});

test("a root rotation reaches the reseller server: unknown roots wait for the package and each build gets its root", async () => {
  const { setup, reseller, owner, productId, kid } = await certified();
  await configureExchange(owner, productId, reseller.exchangeToken);
  await syncAllExchanges(resellerServer.deps);
  const rootsPath = `/v1/products/${productId}/roots`;
  const added = await vendorServer.request(setup.owner, "POST", rootsPath, { minVersion: "2.0.0" });
  expect(added.status).toBe(201);
  const root = added.json as { id: string; publicKey: string };
  const promoted = await vendorServer.request(setup.owner, "POST", `${rootsPath}/${root.id}/promote`, { force: true });
  expect([promoted.status, promoted.text]).toEqual([200, promoted.text]);

  const early = await resellerServer.request(owner, "POST", `/v1/products/${productId}/reseller-exchange/sync`);
  expect(early.json).toMatchObject({ lastError: "root_unknown" });

  vendorServer.clock.advance(1000);
  const file = await downloadPackage(setup);
  expect(file.roots.map((row) => row.publicKey)[0]).toBe(root.publicKey);
  const imported = await importPackage(owner, file);
  expect([imported.status, imported.status === 200 ? "" : imported.text]).toEqual([200, ""]);
  const synced = await resellerServer.request(owner, "POST", `/v1/products/${productId}/reseller-exchange/sync`);
  expect(synced.json).toMatchObject({ installed: true, lastError: null });

  const scope = { vendorId: owner.vendorId, productId, mode: "test" as const };
  const [local] = await resellerServer.db.select().from(roots).where(eq(roots.publicKey, root.publicKey));
  expect(local).toMatchObject({ minVersion: "2.0.0", status: "active" });
  const signerFor = (version: string | null) =>
    resellerServer.db.transaction((tx) => activeSigner(resellerServer.deps, tx, scope, null, version));
  expect((await signerFor("2.1.0")).rootId).toBe(local?.id ?? "");
  const old = await signerFor("1.0.0");
  expect(old.rootId).not.toBe(local?.id ?? "");
  expect(old.kid).toBe(kid);
});
