import { afterEach, beforeAll, expect, test } from "bun:test";
import { emissionReports } from "@marquekey/db/enterprise/emission-reports";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { notificationEvents } from "@marquekey/db/notifications";
import { resellers } from "@marquekey/db/resellers";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { emissionBundleOf, readEmissionReport, signEmissionReport } from "@marquekey/root-signing";
import { and, asc, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { type Deps, scopeOf } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { withLicense } from "../../licenses/testing/licenses.fixtures.ts";
import { resellerIssuerKey } from "../../trust/trust.resellers.ts";
import { generateEmissionReports, warnMissingEmissionReports } from "./emission-reports.jobs.ts";

const VENDOR_URL = "https://licenses.vendor.test";
const PARTNER_URL = "https://licenses.partner.test";
const CLOSED_PERIOD = "2025-12";

const harness = useHarness("emission_reports", undefined, { publicUrl: VENDOR_URL });
const partnerServer = useHarness("emission_reports_partner", undefined, { publicUrl: PARTNER_URL });

let seeds = 0;
let issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
});

beforeAll(() => {
  harness.deps.outbound = {
    ...harness.deps.outbound,
    fetch: (input, init) => {
      partnerServer.clock.set(harness.clock.now());
      return partnerRequest(String(input), new Headers(init?.headers ?? {}));
    },
    allowsPlainHttp: () => false,
  };
  partnerServer.deps.outbound = {
    ...partnerServer.deps.outbound,
    fetch: (input, init) =>
      harness.app.request(String(input), { headers: new Headers(init?.headers ?? {}) }) as Promise<Response>,
    allowsPlainHttp: () => false,
  };
});

let partnerRequest: (url: string, headers: Headers) => Promise<Response> = () => {
  throw new Error("no partner server in this test");
};

interface ReportView {
  id: string;
  period: string;
  status: string;
  source: string;
  failureCode: string | null;
  data: {
    licenses: { active: number; createdInPeriod: number; endedInPeriod: number };
    activations: { active: number; createdInPeriod: number };
    byPlan: { plan: string; active: number; createdInPeriod: number }[];
    trials: { started: number; converted: number };
  } | null;
}

interface SignedView {
  bundle: string;
  resellerId: string;
  period: string;
  kid: string;
}

async function vendor() {
  return withLicense(harness);
}

type Vendor = Awaited<ReturnType<typeof vendor>>;

async function partnerOf(setup: Vendor, topology: "tenant" | "server" = "tenant") {
  seeds += 1;
  const created = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `partner-${seeds}`,
    name: `Partner ${seeds}`,
    topology,
    contactEmail: `ops${seeds}@partner.example`,
    ceiling: { features: ["*"], limits: {} },
  });
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  if (topology === "tenant") {
    expect((await harness.request(setup.owner, "POST", `/v1/resellers/${id}/issuers`)).status).toBe(200);
    const ctx = createFixtureContext(harness.sql, {
      seed: `emission:${id}`,
      tenant: { ...setup.scope, resellerId: id },
    });
    await makeProductHost(ctx, { verifiedAt: harness.clock.now() });
  }
  const admin: TestPrincipal = {
    vendorId: setup.scope.vendorId,
    mode: "test",
    resellerId: id,
    credential: "cookie",
    resellerRole: "reseller_admin",
  };
  return { id, admin };
}

async function sell(setup: Vendor, seller: TestPrincipal) {
  seeds += 1;
  const plan = await harness.request(seller, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: `plan-${seeds}`,
    name: "Partner plan",
    features: ["reports"],
    limits: {},
    maxActivations: 3,
  });
  const customer = await harness.request(seller, "POST", "/v1/customers", { name: "Very Private Customer" });
  const license = await harness.request(seller, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
  expect([plan.status, customer.status, license.status]).toEqual([201, 201, 201]);
  return (license.json as { license: { id: string } }).license.id;
}

async function activeIssuerOf(setup: Vendor, resellerId: string) {
  const [row] = await harness.db
    .select()
    .from(resellerIssuers)
    .where(and(eq(resellerIssuers.resellerId, resellerId), eq(resellerIssuers.status, "active")));
  if (!row) {
    throw new Error("the reseller has no active issuer");
  }
  expect(row.vendorId).toBe(setup.scope.vendorId);
  return row;
}

async function signedBy(
  setup: Vendor,
  issuer: Awaited<ReturnType<typeof activeIssuerOf>>,
  claims: { sub?: string; period?: string; iat?: Date; data?: Record<string, unknown> },
) {
  const scope = scopeOf(setup.scope);
  const key = await resellerIssuerKey(harness.deps, harness.db, scope, issuer);
  const signingKey = key.signingKey;
  if (typeof signingKey === "function") {
    throw new Error("the issuer of these tests keeps its key on the server");
  }
  const signed = await signEmissionReport(
    async (message) => new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey, new Uint8Array(message))),
    {
      kid: issuer.kid,
      product: scope.productId,
      mode: "test",
      sub: claims.sub ?? issuer.resellerId,
      period: claims.period ?? CLOSED_PERIOD,
      data: claims.data ?? {
        generatedAt: harness.clock.now().toISOString(),
        licenses: { active: 3, suspended: 0, createdInPeriod: 1, endedInPeriod: 0 },
        activations: { active: 2, createdInPeriod: 1 },
        byPlan: [{ plan: "Partner plan", active: 3, createdInPeriod: 1 }],
        maxUsageObserved: { seats: 9 },
        trials: { started: 1, converted: 0 },
      },
      now: numericDate(claims.iat ?? harness.clock.now()),
      verifyWith: key.jwk,
    },
  );
  return emissionBundleOf(issuer.certificate ?? "", signed);
}

function upload(setup: Vendor, resellerId: string, bundle: string) {
  return harness.request(setup.owner, "POST", `/v1/resellers/${resellerId}/emission-reports`, { bundle });
}

async function rowsOf(resellerId: string) {
  return harness.db
    .select()
    .from(emissionReports)
    .where(eq(emissionReports.resellerId, resellerId))
    .orderBy(asc(emissionReports.createdAt), asc(emissionReports.id));
}

async function eventsOf(vendorId: string, action: "received" | "invalid" | "missing") {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, `emission_report.${action}`)));
}

async function expectRejected(setup: Vendor, resellerId: string, bundle: string, failureCode: string) {
  const response = await upload(setup, resellerId, bundle);
  expect([response.status, response.json]).toEqual([
    422,
    expect.objectContaining({ code: "emission_report_invalid", failureCode }),
  ]);
  const rows = await rowsOf(resellerId);
  expect(rows.at(-1)).toMatchObject({ status: "invalid", failureCode, data: {}, source: "uploaded" });
  const listed = await harness.request(setup.owner, "GET", `/v1/resellers/${resellerId}/emission-reports`);
  expect((listed.json as { data: ReportView[] }).data[0]).toMatchObject({ status: "invalid", failureCode, data: null });
  const logged = await eventsOf(setup.scope.vendorId, "invalid");
  expect(logged.at(-1)?.data).toMatchObject({ resellerId, failureCode });
}

test("the reseller signs its month without customer data and the vendor verifies it", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  harness.clock.set(new Date("2026-01-10T00:00:00Z"));
  const licenseId = await sell(setup, partner.admin);
  await sell(setup, partner.admin);
  await sell(setup, setup.owner);
  await harness.request(partner.admin, "POST", `/v1/licenses/${licenseId}/revoke`, { reason: "fraud" });
  harness.clock.set(new Date("2026-02-01T02:00:00Z"));
  const response = await harness.request(
    partner.admin,
    "GET",
    `/v1/reports/emission/signed?period=2026-01&productId=${setup.scope.productId}`,
  );
  expect(response.status).toBe(200);
  const signed = response.json as SignedView;
  expect(signed).toMatchObject({ resellerId: partner.id, period: "2026-01" });
  expect(response.text).not.toContain("Very Private Customer");
  const leaf = parseCompactJws(parseBundle(signed.bundle, "emission-report+jwt").leaf, "emission-report+jwt");
  expect(leaf.payload).toMatchObject({
    aud: setup.scope.productId,
    mod: "test",
    sub: partner.id,
    period: "2026-01",
    data: {
      licenses: { active: 1, suspended: 0, createdInPeriod: 2, endedInPeriod: 1 },
      activations: { active: 0, createdInPeriod: 0 },
      byPlan: expect.arrayContaining([{ plan: "Partner plan", active: 1, createdInPeriod: 1 }]),
      trials: { started: 0, converted: 0 },
    },
  });
  expect(JSON.stringify(leaf.payload)).not.toContain("Very Private Customer");
  const uploaded = await upload(setup, partner.id, signed.bundle);
  expect(uploaded.status).toBe(201);
  expect(uploaded.json).toMatchObject({ status: "valid", source: "uploaded", period: "2026-01", failureCode: null });
  expect((await eventsOf(setup.scope.vendorId, "received")).map((row) => row.data)).toEqual([
    expect.objectContaining({ resellerId: partner.id, period: "2026-01", source: "uploaded" }),
  ]);
});

test("an altered report is kept as invalid, with its code and without its data", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const bundle = await signedBy(setup, await activeIssuerOf(setup, partner.id), {});
  const { certificate, leaf } = parseBundle(bundle, "emission-report+jwt");
  const [header, payload, signature] = leaf.split(".");
  const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8"));
  claims.data.licenses.active = 1;
  const altered = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  await expectRejected(setup, partner.id, emissionBundleOf(certificate, altered), "bad_signature");
  await expect(readEmissionReport(bundle, { product: setup.scope.productId, roots: [], now: 0 })).rejects.toMatchObject(
    {
      code: "unknown_root",
    },
  );
});

test("a text that is no report answers 422, leaves no row and is recorded", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const response = await upload(setup, partner.id, "not a report");
  expect([response.status, response.json]).toEqual([
    422,
    expect.objectContaining({ code: "emission_report_invalid", failureCode: "malformed", reportId: null }),
  ]);
  expect(await rowsOf(partner.id)).toEqual([]);
  expect(await eventsOf(setup.scope.vendorId, "invalid")).toHaveLength(1);
});

test("a report of another reseller does not count for this one, by subject or by issuer", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const other = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, other.id);
  await expectRejected(setup, partner.id, await signedBy(setup, issuer, {}), "reseller_mismatch");
  await expectRejected(setup, partner.id, await signedBy(setup, issuer, { sub: partner.id }), "reseller_mismatch");
});

test("a report of an issuer revoked in its period, or signed after the revocation, is invalid", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  const signedBefore = await signedBy(setup, issuer, {});
  harness.clock.set(new Date("2026-01-15T00:00:00Z"));
  const revoked = await harness.request(
    setup.owner,
    "POST",
    `/v1/resellers/${partner.id}/issuers/${issuer.kid}/revoke`,
  );
  expect(revoked.status).toBe(200);
  expect((await upload(setup, partner.id, signedBefore)).status).toBe(201);
  const inItsPeriod = await signedBy(setup, issuer, { period: "2026-01", iat: new Date("2026-02-01T01:00:00Z") });
  const afterwards = await signedBy(setup, issuer, { iat: new Date("2026-01-16T00:00:00Z") });
  harness.clock.set(new Date("2026-02-02T00:00:00Z"));
  await expectRejected(setup, partner.id, inItsPeriod, "issuer_revoked");
  await expectRejected(setup, partner.id, afterwards, "issuer_revoked");
});

test("a report of a future or an open month is invalid, even if it claims to be signed later", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  await expectRejected(setup, partner.id, await signedBy(setup, issuer, { period: "2026-03" }), "not_yet_valid");
  await expectRejected(setup, partner.id, await signedBy(setup, issuer, { period: "2026-01" }), "not_yet_valid");
  const fromTheFuture = await signedBy(setup, issuer, { period: "2026-01", iat: new Date("2026-02-02T00:00:00Z") });
  await expectRejected(setup, partner.id, fromTheFuture, "not_yet_valid");
  harness.clock.set(new Date("2026-02-02T00:00:00Z"));
  const signedTooEarly = await signedBy(setup, issuer, { period: "2026-01", iat: new Date("2026-01-20T00:00:00Z") });
  await expectRejected(setup, partner.id, signedTooEarly, "not_yet_valid");
});

test("a report whose certificate ended, or with data of another shape, is invalid", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  await expectRejected(setup, partner.id, await signedBy(setup, issuer, { data: { licenses: 3 } }), "malformed");
  const bundle = await signedBy(setup, issuer, {});
  harness.clock.set(new Date((issuer.exp?.getTime() ?? 0) + 40 * 86_400_000));
  await expectRejected(setup, partner.id, bundle, "issuer_expired");
});

test("a repeated report supersedes the previous one, which stays, and an invalid one supersedes nothing", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  const first = await signedBy(setup, issuer, {});
  expect((await upload(setup, partner.id, first)).status).toBe(201);
  harness.clock.advance(60_000);
  const second = await signedBy(setup, issuer, {});
  expect((await upload(setup, partner.id, second)).status).toBe(201);
  const { certificate, leaf } = parseBundle(second, "emission-report+jwt");
  const broken = emissionBundleOf(certificate, `${leaf.slice(0, -4)}AAAA`);
  harness.clock.advance(60_000);
  expect((await upload(setup, partner.id, broken)).status).toBe(422);
  expect((await rowsOf(partner.id)).map((row) => row.status)).toEqual(["superseded", "valid", "invalid"]);
  harness.clock.advance(60_000);
  expect((await upload(setup, partner.id, first)).status).toBe(201);
  expect((await rowsOf(partner.id)).map((row) => row.status)).toEqual(["superseded", "superseded", "invalid", "valid"]);
});

test("a rejected report sent with an idempotency key is still kept and listed as invalid", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  const first = await signedBy(setup, issuer, {});
  expect((await upload(setup, partner.id, first)).status).toBe(201);
  const { certificate, leaf } = parseBundle(first, "emission-report+jwt");
  const broken = emissionBundleOf(certificate, `${leaf.slice(0, -4)}AAAA`);
  harness.clock.advance(60_000);
  const response = await harness.request(
    setup.owner,
    "POST",
    `/v1/resellers/${partner.id}/emission-reports`,
    { bundle: broken },
    { headers: { "idempotency-key": "emission-report-rejected-0001" } },
  );
  expect(response.status).toBe(422);
  const rows = await rowsOf(partner.id);
  expect(rows.map((row) => row.status)).toEqual(["valid", "invalid"]);
  expect((response.json as { reportId: string }).reportId).toBe(rows[1]?.id ?? "");
  const listed = await harness.request(setup.owner, "GET", `/v1/resellers/${partner.id}/emission-reports`);
  expect((listed.json as { data: ReportView[] }).data[0]).toMatchObject({
    status: "invalid",
    failureCode: "bad_signature",
  });
  expect((await eventsOf(setup.scope.vendorId, "invalid")).length).toBe(1);
});

test("two reports of a month uploaded at once leave exactly one valid", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const bundle = await signedBy(setup, await activeIssuerOf(setup, partner.id), {});
  const responses = await Promise.all([1, 2, 3, 4].map(() => upload(setup, partner.id, bundle)));
  expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201]);
  const rows = await rowsOf(partner.id);
  expect(rows.filter((row) => row.status === "valid")).toHaveLength(1);
  expect(rows.filter((row) => row.status === "superseded")).toHaveLength(3);
});

test("the job signs the closed month of each active tenant reseller once", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const own = await partnerOf(setup, "server");
  const suspended = await partnerOf(setup);
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${suspended.id}/suspend`)).status).toBe(200);
  harness.clock.set(new Date("2026-01-20T00:00:00Z"));
  await sell(setup, partner.admin);
  harness.clock.set(new Date("2026-02-01T01:00:00Z"));
  const tooNew = await partnerOf(setup);
  harness.clock.set(new Date("2026-02-01T01:30:00Z"));
  await generateEmissionReports(harness.deps);
  await generateEmissionReports(harness.deps);
  const rows = await rowsOf(partner.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ source: "generated", status: "valid", period: "2026-01", failureCode: null });
  expect(await rowsOf(own.id)).toEqual([]);
  expect(await rowsOf(suspended.id)).toEqual([]);
  expect(await rowsOf(tooNew.id)).toEqual([]);
  expect((await eventsOf(setup.scope.vendorId, "received")).map((row) => row.actorType)).toEqual(["system"]);
});

test("the day a report is due the owner hears about the missing one, once", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup, "server");
  await partnerOf(setup);
  await harness.db.update(resellers).set({ status: "active" }).where(eq(resellers.id, partner.id));
  harness.clock.set(new Date("2026-02-01T01:30:00Z"));
  await generateEmissionReports(harness.deps);
  harness.clock.set(new Date("2026-02-09T07:30:00Z"));
  await warnMissingEmissionReports(harness.deps);
  expect(await eventsOf(setup.scope.vendorId, "missing")).toEqual([]);
  harness.clock.set(new Date("2026-02-10T07:30:00Z"));
  await warnMissingEmissionReports(harness.deps);
  await warnMissingEmissionReports(harness.deps);
  const missing = await eventsOf(setup.scope.vendorId, "missing");
  expect(missing.map((row) => row.data)).toEqual([{ resellerId: partner.id, period: "2026-01" }]);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(
        eq(notificationEvents.vendorId, setup.scope.vendorId),
        eq(notificationEvents.type, "emission_report.missing"),
      ),
    );
  expect(notices).toHaveLength(1);
});

test("the CSV holds the valid report of each period, one metric per row", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  expect((await upload(setup, partner.id, await signedBy(setup, issuer, {}))).status).toBe(201);
  harness.clock.advance(60_000);
  expect((await upload(setup, partner.id, await signedBy(setup, issuer, {}))).status).toBe(201);
  const response = await harness.request(setup.owner, "GET", `/v1/resellers/${partner.id}/emission-reports/export`);
  expect(response.status).toBe(200);
  const lines = response.text.trim().split("\n");
  expect(lines[0]).toBe("period,metric,name,value");
  expect(lines).toContain("2025-12,licenses.active,,3");
  expect(lines).toContain("2025-12,plan.active,Partner plan,3");
  expect(lines).toContain("2025-12,usage.max,seats,9");
  expect(lines.filter((line) => line.includes("licenses.active"))).toHaveLength(1);
});

test("a reseller reads its own reports and nobody else's, and cannot upload them", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const other = await partnerOf(setup);
  const bundle = await signedBy(setup, await activeIssuerOf(setup, partner.id), {});
  expect((await upload(setup, partner.id, bundle)).status).toBe(201);
  const path = `/v1/resellers/${partner.id}/emission-reports`;
  expect((await harness.request(partner.admin, "GET", path)).status).toBe(200);
  expect((await harness.request(other.admin, "GET", path)).status).toBe(404);
  expect((await harness.request(partner.admin, "POST", path, { bundle })).status).toBe(403);
});

test("the signed report needs a closed month and an issuer with report.sign", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const path = (period: string) => `/v1/reports/emission/signed?period=${period}&productId=${setup.scope.productId}`;
  expect((await harness.request(partner.admin, "GET", path("2026-01"))).json).toMatchObject({
    code: "invalid_request",
  });
  expect((await harness.request(partner.admin, "GET", path("2026-02"))).json).toMatchObject({
    code: "invalid_request",
  });
  expect((await harness.request(setup.owner, "GET", path(CLOSED_PERIOD))).json).toMatchObject({
    code: "reseller_certificate_missing",
  });
});

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return { deps, app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

test("without resellers.reports what arrived stays readable, nothing new arrives and the reseller keeps signing", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const issuer = await activeIssuerOf(setup, partner.id);
  const bundle = await signedBy(setup, issuer, {});
  expect((await upload(setup, partner.id, bundle)).status).toBe(201);
  const { deps, app } = await lockedApp();
  const path = `/v1/resellers/${partner.id}/emission-reports`;
  const locked = { code: "feature_not_licensed", capability: "resellers.reports" };
  expect((await app.request(setup.owner, "POST", path, { bundle })).json).toMatchObject(locked);
  expect((await app.request(setup.owner, "POST", `${path}/pull`, { period: CLOSED_PERIOD })).json).toMatchObject(
    locked,
  );
  expect(
    (
      await app.request(setup.owner, "PUT", `/v1/resellers/${partner.id}/report-pull`, {
        url: PARTNER_URL,
        apiKey: "k",
      })
    ).json,
  ).toMatchObject(locked);
  expect((await app.request(setup.owner, "GET", path)).status).toBe(200);
  expect((await app.request(setup.owner, "GET", `${path}/export`)).status).toBe(200);
  const signed = await app.request(
    partner.admin,
    "GET",
    `/v1/reports/emission/signed?period=${CLOSED_PERIOD}&productId=${setup.scope.productId}`,
  );
  expect(signed.status).toBe(200);
  harness.clock.set(new Date("2026-02-01T01:30:00Z"));
  await generateEmissionReports(deps);
  harness.clock.set(new Date("2026-02-10T07:30:00Z"));
  await warnMissingEmissionReports(deps);
  expect(await rowsOf(partner.id)).toHaveLength(1);
  expect(await eventsOf(setup.scope.vendorId, "missing")).toEqual([]);
});

async function ownServer() {
  const setup = await vendor();
  const partner = await partnerOf(setup, "server");
  const token = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/exchange-token`);
  const pkg = await harness.request(setup.owner, "GET", `/v1/products/${setup.scope.productId}/package`);
  expect([token.status, pkg.status]).toEqual([200, 200]);
  const owner: TestPrincipal = await partnerOwner();
  const imported = await partnerServer.request(owner, "POST", "/v1/products/import-package", pkg.json);
  expect(imported.status).toBe(200);
  const rotated = await partnerServer.request(
    owner,
    "POST",
    `/v1/products/${setup.scope.productId}/modes/test/issuers/rotate`,
  );
  const change = rotated.json as { issuer: { kid: string }; request: string };
  const signed = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/csr`, {
    request: change.request,
  });
  expect(signed.status).toBe(200);
  const configured = await partnerServer.request(
    owner,
    "PUT",
    `/v1/products/${setup.scope.productId}/reseller-exchange`,
    { url: VENDOR_URL, token: (token.json as { exchangeToken: string }).exchangeToken },
  );
  expect(configured.status).toBe(200);
  return { setup, partner, owner };
}

async function partnerOwner(): Promise<TestPrincipal> {
  const ctx = fixtureContextOf(partnerServer, "partner", { mode: "test" });
  await makeVendor(ctx);
  return { vendorId: ctx.tenant.vendorId, mode: "test", resellerId: null };
}

async function connected() {
  const server = await ownServer();
  const productId = server.setup.scope.productId;
  const sync = await partnerServer.request(server.owner, "POST", `/v1/products/${productId}/reseller-exchange/sync`);
  expect(sync.json).toMatchObject({ lastError: null, resellerId: server.partner.id, installed: true });
  const reader: TestPrincipal = { ...server.owner, credential: "api_key", scopes: ["resellers:read"] };
  const url = `/v1/reports/emission/signed?period=${CLOSED_PERIOD}&productId=${productId}`;
  return { ...server, reader, url };
}

function signedThroughPartner(reader: TestPrincipal) {
  partnerRequest = async (url, headers) => {
    if (headers.get("authorization") !== "Bearer mk_test_partner_key") {
      return new Response("{}", { status: 401 });
    }
    const target = new URL(url);
    const response = await partnerServer.request(reader, "GET", `${target.pathname}${target.search}`);
    return new Response(response.text, { status: response.status });
  };
}

test("the own server of a reseller signs with its exchange id and the vendor pulls it with a sealed key", async () => {
  const { setup, partner, reader, url } = await connected();
  const signed = await partnerServer.request(reader, "GET", url);
  expect(signed.status).toBe(200);
  expect(signed.json).toMatchObject({ resellerId: partner.id, period: CLOSED_PERIOD });
  signedThroughPartner(reader);
  const pullPath = `/v1/resellers/${partner.id}/report-pull`;
  const notConfigured = await harness.request(
    setup.owner,
    "POST",
    `/v1/resellers/${partner.id}/emission-reports/pull`,
    {
      period: CLOSED_PERIOD,
    },
  );
  expect(notConfigured.json).toMatchObject({ code: "invalid_request" });
  const wrongUrl = await harness.request(setup.owner, "PUT", pullPath, {
    url: "http://169.254.169.254/latest",
    apiKey: "mk_test_partner_key",
  });
  expect(wrongUrl.json).toMatchObject({ code: "invalid_request" });
  const configured = await harness.request(setup.owner, "PUT", pullPath, {
    url: PARTNER_URL,
    apiKey: "mk_test_partner_key",
  });
  expect(configured.status).toBe(200);
  expect(configured.json).toMatchObject({ reportPullUrl: PARTNER_URL });
  expect(configured.text).not.toContain("mk_test_partner_key");
  const [row] = await harness.db.select().from(resellers).where(eq(resellers.id, partner.id));
  expect(row?.reportPullKeyEnc).toStartWith("v");
  expect(row?.reportPullKeyEnc).not.toContain("mk_test_partner_key");
  const logged = harness.requestLogs.find((entry) => entry.path === pullPath);
  expect(JSON.stringify(logged)).not.toContain("mk_test_partner_key");
  const pulled = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/emission-reports/pull`, {
    period: CLOSED_PERIOD,
  });
  expect([pulled.status, pulled.text.includes("valid")]).toEqual([201, true]);
  expect(pulled.json).toMatchObject({ source: "pulled", status: "valid", period: CLOSED_PERIOD });
  const read = await harness.request(setup.owner, "GET", `/v1/resellers/${partner.id}`);
  expect(read.text).not.toContain("reportPullKey");
});

test("a server of a reseller without the exchange does not sign, and a refused pull answers 502", async () => {
  const { setup, partner, reader, url } = await connected();
  const productId = setup.scope.productId;
  const put = await harness.request(setup.owner, "PUT", `/v1/resellers/${partner.id}/report-pull`, {
    url: PARTNER_URL,
    apiKey: "mk_test_another_key",
  });
  expect(put.status).toBe(200);
  signedThroughPartner(reader);
  const refused = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/emission-reports/pull`, {
    period: CLOSED_PERIOD,
  });
  expect([refused.status, refused.json]).toEqual([
    502,
    expect.objectContaining({ code: "emission_report_pull_failed" }),
  ]);
  expect(await rowsOf(partner.id)).toEqual([]);
  await partnerServer.sql`delete from reseller_exchange where product_id = ${productId}`;
  const signed = await partnerServer.request(reader, "GET", url);
  expect(signed.json).toMatchObject({ code: "reseller_certificate_missing" });
});

test("only owners and admins upload and pull reports, before the body is read, and the pull key needs a dashboard session", async () => {
  const setup = await vendor();
  const partner = await partnerOf(setup);
  const developer: TestPrincipal = { ...setup.owner, role: "developer" };
  const path = `/v1/resellers/${partner.id}/emission-reports`;
  expect((await harness.request(developer, "POST", path, { bundle: "not a report" })).status).toBe(403);
  expect((await harness.request(developer, "POST", `${path}/pull`, { period: "not a period" })).status).toBe(403);
  const admin: TestPrincipal = { ...setup.owner, role: "admin" };
  expect((await harness.request(admin, "POST", path, { bundle: "not a report" })).status).toBe(422);
  const pullPath = `/v1/resellers/${partner.id}/report-pull`;
  const input = { url: PARTNER_URL, apiKey: "mk_test_partner_key" };
  for (const credential of ["api_key", "cli"] as const) {
    const refused = await harness.request(
      { ...setup.owner, credential, scopes: ["resellers:write"] },
      "PUT",
      pullPath,
      input,
    );
    expect(refused.json, credential).toMatchObject({ code: "panel_session_required" });
  }
});
