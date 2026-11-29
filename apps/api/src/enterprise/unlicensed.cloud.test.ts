import { afterEach, beforeAll, expect, test } from "bun:test";
import { cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import { resellers } from "@marquekey/db/resellers";
import { instanceSettings } from "@marquekey/db/settings";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import { newId } from "@marquekey/platform/ids";
import { count, eq } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../activations/testing/activations.fixtures.ts";
import { DEFAULT_COLORS } from "../brand/brand.palette.ts";
import { assignVendorPlan, planIdOfKey, seedCloudPlans } from "../cloud-plans/cloud-plans.service.ts";
import { useHarness } from "../infra/testing.ts";
import {
  endCustomer,
  expectLimitReached,
  expectNotLicensed,
  type Locked,
  unlicensedLab,
} from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_cloud");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
let counter = 0;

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
        key: "custom-limit",
        kind: "custom",
        name: "Custom",
        supportLevel: "contract",
        sla: "contract",
      })
      .returning({ id: cloudPlans.id });
    await tx.insert(cloudPlanVersions).values({
      planId: custom?.id ?? "",
      id: newId("cpv_", at),
      maxActiveLicenses: 100,
      maxProducts: 3,
      maxUsers: 3,
      maxDomains: 0,
      capabilities: ["resellers.issuers"],
      limits: { resellers: 1 },
      applies: "immediate",
      effectiveFrom: at,
      createdAt: at,
    });
  });
});

afterEach(lab.reset);

async function vendorOn(planKey: string) {
  const setup = await fixtures.licensed();
  await harness.db.transaction(async (tx) => {
    await assignVendorPlan(tx, {
      vendorId: setup.scope.vendorId,
      planId: (await planIdOfKey(tx, planKey)) ?? "",
      assignedBy: "operator",
      at: harness.clock.now(),
    });
  });
  return setup;
}

async function operatorLicensed(): Promise<Locked> {
  const locked = await lab.lock();
  await lab.install(locked, { features: Object.keys(CAPABILITIES) });
  return locked;
}

const attempt = (locked: Locked, setup: Licensed, spec: readonly [string, string, string, unknown]) =>
  locked.app.request(setup.owner, spec[1], spec[2], spec[3]);

const CROSSING = (setup: Licensed) =>
  [
    [
      "resellers.issuers",
      "POST",
      "/v1/resellers",
      {
        productId: setup.scope.productId,
        slug: "cross",
        name: "Cross",
        topology: "tenant",
        contactEmail: "x@partner.example",
        ceiling: { features: [], limits: {} },
      },
    ],
    [
      "products.environments",
      "POST",
      "/v1/environments",
      { productId: setup.scope.productId, slug: "qa", name: "QA", color: "#7c3aed" },
    ],
    [
      "licenses.floating",
      "POST",
      "/v1/plans",
      { productId: setup.scope.productId, slug: "cross-floating", name: "Floating", licensingModel: "floating" },
    ],
    ["brands.multiple", "POST", "/v1/brands", { name: "Cross", colors: DEFAULT_COLORS }],
    ["audit.advanced", "GET", "/v1/events/search", undefined],
    ["reports.advanced", "POST", "/v1/reports/advanced/cohorts", { months: 3 }],
    [
      "events.siem",
      "POST",
      "/v1/siem/destinations",
      { name: "Sink", provider: "http", config: { url: "https://siem.example.test/ingest" }, secrets: {} },
    ],
    ["trust.rotation", "POST", `/v1/products/${setup.scope.productId}/roots`, {}],
    ["resellers.brands", "POST", "/v1/distribution/issuers", { productId: setup.scope.productId }],
    [
      "activations.airgapped",
      "POST",
      "/v1/relays",
      { productId: setup.scope.productId, name: "Plant", publicKey: "x".repeat(43) },
    ],
  ] as const;

test("a vendor whose cloud plan lacks the capability gets the unlicensed behavior even when the operator license has every capability, and its end customers keep refreshing", async () => {
  const setup = await vendorOn("dev");
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await operatorLicensed();
  const first = await locked.app.request(setup.owner, "POST", "/v1/brands", { name: "First", colors: DEFAULT_COLORS });
  expect(first.status, "the first brand is Community").toBe(201);
  for (const spec of CROSSING(setup)) {
    const response = await attempt(locked, setup, spec);
    expect([spec[0], response.status, (response.json as { capability?: string } | null)?.capability]).toEqual([
      spec[0],
      403,
      spec[0],
    ]);
  }
  await customer.refresh(locked.app.request);
  await customer.heartbeat(locked.app.request);
});

test("a vendor whose cloud plan has the capability is not stopped by the gate", async () => {
  const setup = await vendorOn("scale");
  const locked = await operatorLicensed();
  for (const spec of CROSSING(setup)) {
    const response = await attempt(locked, setup, spec);
    expect([spec[0], (response.json as { code?: string } | null)?.code === "feature_not_licensed"]).toEqual([
      spec[0],
      false,
    ]);
  }
});

test("the limit of a cloud plan comes from its version: one more is 409, two concurrent at the last place leave one", async () => {
  const setup = await vendorOn("custom-limit");
  const locked = await operatorLicensed();
  const create = (slug: string) =>
    locked.app.request(setup.owner, "POST", "/v1/resellers", {
      productId: setup.scope.productId,
      slug,
      name: slug,
      topology: "tenant",
      contactEmail: `${slug}@partner.example`,
      ceiling: { features: [], limits: {} },
    });
  counter += 1;
  const results = await Promise.all([create(`cloud-a-${counter}`), create(`cloud-b-${counter}`)]);
  expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
  expectLimitReached(results.find((result) => result.status === 409) ?? results[0]);
  const rows = (
    await harness.db.select({ n: count() }).from(resellers).where(eq(resellers.vendorId, setup.scope.vendorId))
  )[0]?.n;
  expect(rows).toBe(1);
  expectNotLicensed(await locked.app.request(setup.owner, "GET", "/v1/events/search"), "audit.advanced");
});
