import { afterEach, expect, test } from "bun:test";
import { emissionReports } from "@marquekey/db/enterprise/emission-reports";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { numericDate } from "@marquekey/platform/time";
import { emissionBundleOf, signEmissionReport } from "@marquekey/root-signing";
import { and, count, eq } from "drizzle-orm";
import { scopeOf } from "../infra/context.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { resellerIssuerKey } from "../trust/trust.resellers.ts";
import { generateEmissionReports, warnMissingEmissionReports } from "./emission-reports/emission-reports.jobs.ts";
import { expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_reports_emission");
const lab = unlicensedLab(harness);
const CLOSED_PERIOD = "2025-12";
let seeds = 0;

afterEach(lab.reset);

type Vendor = Awaited<ReturnType<typeof withLicense>>;

async function world() {
  const setup = await withLicense(harness);
  seeds += 1;
  const created = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `unl-partner-${seeds}`,
    name: `Partner ${seeds}`,
    topology: "tenant",
    contactEmail: `ops${seeds}@partner.example`,
    ceiling: { features: ["*"], limits: {} },
  });
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${id}/issuers`)).status).toBe(200);
  const ctx = createFixtureContext(harness.sql, {
    seed: `unl-emission:${id}`,
    tenant: { ...setup.scope, resellerId: id },
  });
  await makeProductHost(ctx, { verifiedAt: harness.clock.now() });
  const admin: TestPrincipal = {
    vendorId: setup.scope.vendorId,
    mode: "test",
    resellerId: id,
    credential: "cookie",
    resellerRole: "reseller_admin",
  };
  return { setup, id, admin };
}

async function signedBundle(setup: Vendor, resellerId: string, period = CLOSED_PERIOD) {
  const [issuer] = await harness.db
    .select()
    .from(resellerIssuers)
    .where(and(eq(resellerIssuers.resellerId, resellerId), eq(resellerIssuers.status, "active")));
  if (!issuer) {
    throw new Error("the reseller has no active issuer");
  }
  const scope = scopeOf(setup.scope);
  const key = await resellerIssuerKey(harness.deps, harness.db, scope, issuer);
  const signingKey = key.signingKey;
  if (typeof signingKey === "function") {
    throw new Error("the issuer keeps its key on the server");
  }
  const signed = await signEmissionReport(
    async (message) => new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey, new Uint8Array(message))),
    {
      kid: issuer.kid,
      product: scope.productId,
      mode: "test",
      sub: resellerId,
      period,
      data: {
        generatedAt: harness.clock.now().toISOString(),
        licenses: { active: 3, suspended: 0, createdInPeriod: 1, endedInPeriod: 0 },
        activations: { active: 2, createdInPeriod: 1 },
        byPlan: [{ plan: "Partner plan", active: 3, createdInPeriod: 1 }],
        maxUsageObserved: { seats: 9 },
        trials: { started: 1, converted: 0 },
      },
      now: numericDate(harness.clock.now()),
      verifyWith: key.jwk,
    },
  );
  return emissionBundleOf(issuer.certificate ?? "", signed);
}

const reportRows = async (resellerId: string) =>
  (await harness.db.select({ n: count() }).from(emissionReports).where(eq(emissionReports.resellerId, resellerId)))[0]
    ?.n ?? 0;

const noticesOf = (vendorId: string, action: string) =>
  harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, `emission_report.${action}`)));

test("reports already received stay visible and exportable without resellers.reports", async () => {
  const { setup, id } = await world();
  const bundle = await signedBundle(setup, id);
  const uploaded = await harness.request(setup.owner, "POST", `/v1/resellers/${id}/emission-reports`, { bundle });
  expect(uploaded.status, uploaded.text).toBe(201);
  const locked = await lab.lock();
  const path = `/v1/resellers/${id}/emission-reports`;
  const listed = await locked.app.request(setup.owner, "GET", path);
  expect(listed.status).toBe(200);
  expect((listed.json as { data: { status: string }[] }).data.map((row) => row.status)).toEqual(["valid"]);
  const exported = await locked.app.request(setup.owner, "GET", `${path}/export`);
  expect(exported.status).toBe(200);
  expect(exported.text).toContain("2025-12,licenses.active,,3");
});

test("uploading, pulling and verifying new reports answer 403 without resellers.reports and nothing is stored", async () => {
  const { setup, id } = await world();
  const bundle = await signedBundle(setup, id);
  const locked = await lab.lock();
  const before = await reportRows(id);
  const path = `/v1/resellers/${id}/emission-reports`;
  expectNotLicensed(await locked.app.request(setup.owner, "POST", path, { bundle }), "resellers.reports");
  expectNotLicensed(await locked.app.request(setup.owner, "POST", `${path}/pull`, { period: CLOSED_PERIOD }));
  expectNotLicensed(
    await locked.app.request(setup.owner, "PUT", `/v1/resellers/${id}/report-pull`, {
      url: "https://licenses.partner.test",
      apiKey: "k",
    }),
  );
  expect(await reportRows(id)).toBe(before);
});

test("the missing report notice and the tenant report generation do not run without resellers.reports", async () => {
  const { setup, id } = await world();
  const locked = await lab.lock();
  const before = await reportRows(id);
  harness.clock.set(new Date("2026-02-01T01:30:00Z"));
  await generateEmissionReports(locked.deps);
  expect(await reportRows(id)).toBe(before);
  harness.clock.set(new Date("2026-02-10T07:30:00Z"));
  await warnMissingEmissionReports(locked.deps);
  expect(await noticesOf(setup.scope.vendorId, "missing")).toEqual([]);
  harness.clock.set(new Date("2026-02-01T01:30:00Z"));
  await generateEmissionReports(harness.deps);
  expect(await reportRows(id)).toBe(before + 1);
});

test("the reseller server keeps signing its own report and no data is deleted without resellers.reports", async () => {
  const { setup, id, admin } = await world();
  const bundle = await signedBundle(setup, id);
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${id}/emission-reports`, { bundle })).status).toBe(
    201,
  );
  const before = await reportRows(id);
  const locked = await lab.lock();
  const signed = await locked.app.request(
    admin,
    "GET",
    `/v1/reports/emission/signed?period=${CLOSED_PERIOD}&productId=${setup.scope.productId}`,
  );
  expect(signed.status, signed.text).toBe(200);
  expect(await reportRows(id)).toBe(before);
});
