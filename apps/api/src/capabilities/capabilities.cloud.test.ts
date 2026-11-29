import { afterEach, beforeAll, expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import { instanceLicense } from "@marquekey/db/instance";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import { newId } from "@marquekey/platform/ids";
import { assignVendorPlan, planIdOfKey, seedCloudPlans } from "../cloud-plans/cloud-plans.service.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { POLICIES, requireSession } from "../infra/authz.ts";
import type { App, Deps } from "../infra/context.ts";
import { type Capability, defineRoute, json } from "../infra/http.ts";
import { OPENAPI_PATH } from "../infra/openapi.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { DAY, type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { assertWithinLimit, capabilityLimit, capabilityStatus, listCapabilities } from "./capabilities.service.ts";

const harness = useHarness("capabilities_cloud");
const random = seededRandom("capabilities_cloud");
const ALL = Object.keys(CAPABILITIES) as Capability[];
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const onDev: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "owner" };
const onScale: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "owner" };
const withoutPlan: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  role: "owner",
};
const onCustom: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "owner" };

const gated = {
  file: "capabilities/gated.routes.ts",
  registerRoutes(app: App) {
    for (const capability of ALL) {
      const route = defineRoute({
        method: "get",
        path: `/v1/gated/${capability}`,
        operationId: `gated.${capability.replace(/\.(\w)/g, (_, letter: string) => letter.toUpperCase())}`,
        policy: requireSession,
        capability,
        responses: { 200: json(z.object({ ok: z.boolean() })) },
      });
      app.openapi(route, (c) => c.json({ ok: true }, 200));
    }
  },
};

let issuers: MarquekeyIssuer[] = [];

beforeAll(async () => {
  const at = harness.clock.now();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.plans.enforced", value: true, updatedAt: at })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } });
  await harness.db.transaction(async (tx) => {
    await seedCloudPlans(tx, at);
    const [custom] = await tx
      .insert(cloudPlans)
      .values({
        id: newId("cpl_", at),
        key: "custom-gate",
        kind: "custom",
        name: "Custom",
        supportLevel: "contract",
        sla: "contract",
      })
      .returning({ id: cloudPlans.id });
    const version = {
      planId: custom?.id ?? "",
      maxActiveLicenses: 100,
      maxProducts: 3,
      maxUsers: 3,
      maxDomains: 0,
      capabilities: ["resellers.issuers"],
      applies: "immediate" as const,
      createdAt: at,
    };
    await tx.insert(cloudPlanVersions).values([
      { ...version, id: newId("cpv_", at), limits: { resellers: 1 }, effectiveFrom: at },
      {
        ...version,
        id: newId("cpv_", at),
        capabilities: [],
        limits: { resellers: 5 },
        effectiveFrom: new Date(at.getTime() + 10 * DAY * 1000),
      },
    ]);
    const plans: [TestPrincipal, string][] = [
      [onDev, "dev"],
      [onScale, "scale"],
      [onCustom, "custom-gate"],
    ];
    for (const [principal, key] of plans) {
      await tx
        .insert(vendors)
        .values({ id: principal.vendorId, name: key, slug: principal.vendorId.toLowerCase().replace("_", "-") });
      await assignVendorPlan(tx, {
        vendorId: principal.vendorId,
        planId: (await planIdOfKey(tx, key)) ?? "",
        assignedBy: "operator",
        at,
      });
    }
  });
});

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
});

async function cloud(operatorLicense: "none" | "installed" = "installed") {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const { request } = harness.withRoutes([...ROUTE_MODULES, gated], AUTHZ_MATRIX, deps);
  if (operatorLicense === "installed") {
    const offline = await request(operator, "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: "mk_lic_live_correct-horse-battery-staple",
    });
    const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
      plan: "cloud_operator",
      features: [...ALL],
      limits: {},
    });
    expect((await request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  }
  const open = async (principal: TestPrincipal, capability: Capability) => {
    const response = await request(principal, "GET", `/v1/gated/${capability}`);
    return response.status === 403 ? (response.json as { code: string }).code : response.status;
  };
  return { deps, request, open };
}

const EXPECTED = {
  "billing.stripePanel": { onDev: 200, onScale: 200, withoutPlan: 200 },
  "instance.ha": { onDev: 200, onScale: 200, withoutPlan: 200 },
  "usage.metering": { onDev: 200, onScale: 200, withoutPlan: "feature_not_licensed" },
  "data.portability": { onDev: 200, onScale: 200, withoutPlan: "feature_not_licensed" },
  "auth.sso": { onDev: "feature_not_licensed", onScale: 200, withoutPlan: "feature_not_licensed" },
  "resellers.issuers": { onDev: "feature_not_licensed", onScale: 200, withoutPlan: "feature_not_licensed" },
  "store.providers": { onDev: "feature_not_licensed", onScale: 200, withoutPlan: "feature_not_licensed" },
} as const satisfies Partial<Record<Capability, Record<string, number | string>>>;

const PRINCIPALS = { onDev, onScale, withoutPlan } as const;

for (const [state, advanceDays] of [
  ["valid", 0],
  ["grace", 31],
  ["expired", 45],
] as const) {
  test(`with the operator license ${state}, instance capabilities follow it and vendor ones only the plan`, async () => {
    const { open, request } = await cloud();
    harness.clock.advance(advanceDays * DAY * 1000);
    const status = await request(operator, "GET", "/v1/marquekey-license");
    expect((status.json as { state: string }).state).toBe(state);
    for (const [capability, byVendor] of Object.entries(EXPECTED) as [Capability, Record<string, number | string>][]) {
      const isInstance = CAPABILITIES[capability].scope === "instance";
      for (const [name, principal] of Object.entries(PRINCIPALS)) {
        const expected = isInstance && state === "expired" ? "feature_not_licensed" : (byVendor[name] ?? "missing");
        expect([capability, name, await open(principal, capability)]).toEqual([capability, name, expected]);
      }
    }
  });
}

test("without an operator license the plan still decides every vendor capability", async () => {
  const { open, deps } = await cloud("none");
  expect(await open(onScale, "auth.sso")).toBe(200);
  expect(await open(onDev, "usage.metering")).toBe(200);
  expect(await open(onDev, "auth.sso")).toBe("feature_not_licensed");
  expect(await open(onScale, "billing.stripePanel")).toBe("feature_not_licensed");
  expect(await capabilityStatus(deps, "trust.kms", onDev.vendorId)).toBe("locked");
  expect(await capabilityStatus(deps, "auth.sso", null)).toBe("locked");
});

test("in POC the instance capabilities are on and the vendor ones still follow the plan", async () => {
  expect(await capabilityStatus(harness.deps, "billing.stripePanel", null)).toBe("enabled");
  expect(await capabilityStatus(harness.deps, "auth.sso", onDev.vendorId)).toBe("locked");
  expect(await capabilityStatus(harness.deps, "auth.sso", onScale.vendorId)).toBe("enabled");
  const listed = Object.fromEntries(
    (await listCapabilities(harness.deps, onDev.vendorId)).items.map((item) => [item.capability, item.status]),
  );
  expect(listed).toMatchObject({ "billing.stripePanel": "enabled", "usage.metering": "enabled", "auth.sso": "locked" });
});

test("limits come from the current version of the plan, unlimited when the key is absent", async () => {
  const { deps } = await cloud();
  const actor = { type: "system" } as const;
  expect(await capabilityLimit(deps, "resellers", onScale.vendorId)).toBeNull();
  expect(await capabilityLimit(deps, "resellers", onCustom.vendorId)).toBe(1);
  expect(await capabilityLimit(deps, "resellers", withoutPlan.vendorId)).toBe(0);
  await assertWithinLimit(deps, { vendorId: onScale.vendorId, limitKey: "resellers", used: 500, actor });
  const failure = await assertWithinLimit(deps, {
    vendorId: onCustom.vendorId,
    limitKey: "resellers",
    used: 1,
    actor,
  }).catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: "marquekey_limit_reached", extra: { limitKey: "resellers", limit: 1 } });
  const listed = (await listCapabilities(deps, onCustom.vendorId)).items.find(
    (item) => item.capability === "resellers.issuers",
  );
  expect(listed).toMatchObject({ status: "enabled", limit: 1 });
  harness.clock.advance(10 * DAY * 1000);
  expect(await capabilityStatus(deps, "resellers.issuers", onCustom.vendorId)).toBe("locked");
  expect(await capabilityLimit(deps, "resellers", onCustom.vendorId)).toBe(5);
});

test("webhooks, the store, the portal and /v1/instance carry no capability", async () => {
  const served = await harness.request(onScale, "GET", OPENAPI_PATH);
  const { paths } = served.json as { paths: Record<string, Record<string, Record<string, unknown>>> };
  const open = ["/v1/stripe/", "/v1/portal/", "/v1/store/", "/v1/instance/"];
  const walked = Object.entries(paths).filter(([path]) => open.some((prefix) => path.startsWith(prefix)));
  expect(walked.length).toBeGreaterThan(50);
  const gatedPaths = walked.flatMap(([path, item]) =>
    Object.entries(item).flatMap(([method, operation]) => ("x-capability" in operation ? [`${method} ${path}`] : [])),
  );
  expect(gatedPaths).toEqual([]);
});

test("a vendor owner of cloud can't reach any instance route", async () => {
  const served = await harness.request(onScale, "GET", OPENAPI_PATH);
  const { paths } = served.json as { paths: Record<string, Record<string, { "x-auth-policy"?: string }>> };
  const instancePolicies = new Set(
    POLICIES.filter((policy) => policy.scope === "instance").map((policy) => policy.name),
  );
  const reached: string[] = [];
  let walked = 0;
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!instancePolicies.has(operation["x-auth-policy"] ?? "")) {
        continue;
      }
      const hasBody = !["get", "delete", "head"].includes(method);
      const url = path.replace(/\{[^}]+\}/g, "ven_01J00000000000000000000000");
      const response = await harness.request(onScale, method.toUpperCase(), url, hasBody ? {} : undefined);
      walked += 1;
      if (response.status !== 403) {
        reached.push(`${method.toUpperCase()} ${path} -> ${response.status}`);
      }
    }
  }
  expect(walked).toBeGreaterThan(10);
  expect(reached).toEqual([]);
});
