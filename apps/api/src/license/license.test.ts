import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { instanceLicense } from "@marquekey/db/instance";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { instanceLicenseState, refreshOnSchedule } from "./license.service.ts";
import { DAY, type MarquekeyIssuer, startMarquekeyIssuer } from "./license.test-lab.ts";
import { MARQUEKEY_PUBLIC_KEYS } from "./marquekey.keys.ts";

const harness = useHarness("license");
const random = seededRandom("license");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "owner" };
const KEY = "mk_lic_live_correct-horse-battery-staple";

let issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "license.serverUrl"));
});

async function licensed(options?: Parameters<typeof startMarquekeyIssuer>[1]) {
  const issuer = await startMarquekeyIssuer(harness.clock.now, options);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const { request } = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const call = (method: string, path: string, body?: unknown) =>
    request(operator, method, `/v1/marquekey-license${path}`, body);
  async function installOffline(overrides: Parameters<MarquekeyIssuer["answer"]>[2] = {}) {
    const offline = await call("POST", "/offline-request", { licenseKey: KEY });
    expect(offline.status).toBe(200);
    const { kind, request: signed } = offline.json as { kind: string; request: string };
    expect(kind).toBe("activation");
    const installed = await call("POST", "/install", { bundle: await issuer.answer(signed, "file", overrides) });
    expect(installed.status).toBe(200);
    return installed.json as Status;
  }
  return { issuer, deps, call, request, installOffline };
}

interface Status {
  state: string;
  reason: string | null;
  license: { id: string; features: string[]; limits: Record<string, number>; expiresAt: string } | null;
}

async function state(call: Awaited<ReturnType<typeof licensed>>["call"]): Promise<Status> {
  const response = await call("GET", "");
  expect(response.status).toBe(200);
  return response.json as Status;
}

test("the build has no Marquekey key yet, so the instance runs as POC and asks for no license", async () => {
  expect(MARQUEKEY_PUBLIC_KEYS).toEqual([]);
  const status = await harness.request(operator, "GET", "/v1/marquekey-license");
  expect(status.json).toMatchObject({ state: "poc", license: null });
  const activate = await harness.request(operator, "POST", "/v1/marquekey-license/activate", { licenseKey: KEY });
  expect(activate.status).toBe(409);
  expect((activate.json as { code: string }).code).toBe("marquekey_license_not_required");
  expect(await harness.db.select().from(instanceLicense)).toEqual([]);
});

test("main.ts never passes marquekeyPublicKeys, so production always uses the built-in constant", () => {
  const main = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  const deps = readFileSync(new URL("../infra/deps.ts", import.meta.url), "utf8");
  expect(main).toContain("createApp(deps)");
  expect(main).not.toContain("marquekeyPublicKeys");
  expect(deps).not.toContain("marquekeyPublicKeys");
});

test("only the operator of the instance reads and changes the license of Marquekey", async () => {
  const { request } = await licensed();
  expect((await request(owner, "GET", "/v1/marquekey-license")).status).toBe(403);
  expect((await request(owner, "POST", "/v1/marquekey-license/refresh")).status).toBe(403);
  expect((await request(null, "GET", "/v1/marquekey-license")).status).toBe(401);
});

test("with the key and no license the instance is unlicensed and reading it creates no identity", async () => {
  const { call, deps } = await licensed();
  expect(await state(call)).toMatchObject({ state: "unlicensed", license: null });
  expect(await instanceLicenseState(deps)).toBe("unlicensed");
  expect(await harness.db.select().from(instanceLicense)).toEqual([]);
});

test("an offline request and the file from the issuer install a valid license, sealed in the database", async () => {
  const { installOffline, call } = await licensed();
  const installed = await installOffline();
  expect(installed).toMatchObject({
    state: "valid",
    reason: null,
    license: { id: "lic_01JB7R1N8C", features: ["auth.sso", "resellers.issuers"], limits: { resellers: 2 } },
  });
  const [row] = await harness.db.select().from(instanceLicense);
  expect(row?.state).toBe("valid");
  expect(row?.bundle?.startsWith("mkb1~")).toBe(true);
  expect(row?.storageEnc?.startsWith("v2.")).toBe(true);
  expect(row?.storageEnc).not.toContain("lkh");
  expect((await state(call)).state).toBe("valid");
});

test("the license key activates online against the license server of the setting", async () => {
  const { issuer, call } = await licensed();
  await harness.db.insert(instanceSettings).values({ key: "license.serverUrl", value: issuer.url });
  const activated = await call("POST", "/activate", { licenseKey: KEY });
  expect(activated.status).toBe(200);
  expect(activated.json).toMatchObject({ state: "valid", license: { id: "lic_01JB7R1N8C" } });
});

test("a license in grace keeps working and an expired one says why", async () => {
  const { installOffline, call } = await licensed();
  await installOffline();
  harness.clock.advance(31 * DAY * 1000);
  expect(await state(call)).toMatchObject({ state: "grace", reason: null });
  harness.clock.advance(14 * DAY * 1000);
  expect(await state(call)).toMatchObject({ state: "expired", reason: "license_expired" });
});

test("an expired issuer certificate expires the license before its own date", async () => {
  const { installOffline, call } = await licensed({ issuerLifeSeconds: 10 * DAY, issuerGraceSeconds: DAY });
  await installOffline({ exp: Math.floor(harness.clock.now().getTime() / 1000) + 5 * DAY });
  harness.clock.advance(12 * DAY * 1000);
  expect(await state(call)).toMatchObject({ state: "expired", reason: "license_expired" });
});

test("a clock moved back expires the license with clock_rollback", async () => {
  const { installOffline, call } = await licensed();
  await installOffline();
  harness.clock.advance(5 * DAY * 1000);
  expect((await call("POST", "/refresh")).json).toMatchObject({ state: "valid" });
  harness.clock.advance(-3 * DAY * 1000);
  expect(await state(call)).toMatchObject({ state: "expired", reason: "clock_rollback" });
});

test("Refresh now brings the revocation of the issuer and the license stops", async () => {
  const { installOffline, call, issuer } = await licensed();
  await installOffline();
  await issuer.revokeIssuer();
  const refreshed = await call("POST", "/refresh");
  expect(refreshed.status).toBe(200);
  expect(refreshed.json).toMatchObject({ state: "expired", reason: "revoked_issuer" });
  const [row] = await harness.db.select().from(instanceLicense);
  expect(row?.state).toBe("expired");
});

test("the scheduled refresh skips POC and an instance without a license, and never throws", async () => {
  await refreshOnSchedule(harness.deps);
  const { deps, installOffline, issuer } = await licensed();
  await refreshOnSchedule(deps);
  expect(await harness.db.select().from(instanceLicense)).toEqual([]);
  await installOffline();
  await issuer.close();
  issuers = [];
  await refreshOnSchedule(deps);
  expect(await instanceLicenseState(deps)).toBe("valid");
});

test("an unreachable server answers 503 and a wrong file 422, and the license stays as it was", async () => {
  const { installOffline, call, issuer } = await licensed();
  await installOffline();
  await issuer.close();
  issuers = [];
  const offline = await call("POST", "/refresh");
  expect(offline.status).toBe(503);
  expect((offline.json as { code: string }).code).toBe("marquekey_license_unreachable");
  const wrong = await call("POST", "/install", { bundle: "MK1.not-a-license" });
  expect(wrong.status).toBe(422);
  expect((wrong.json as { code: string }).code).toBe("marquekey_license_rejected");
  expect((await state(call)).state).toBe("valid");
});

test("deactivating frees the license and the instance goes back to unlicensed", async () => {
  const { installOffline, call } = await licensed();
  await installOffline();
  const deactivated = await call("POST", "/deactivate");
  expect(deactivated.status).toBe(200);
  expect(deactivated.json).toMatchObject({ state: "unlicensed", license: null });
});
