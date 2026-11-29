import { expect, test } from "bun:test";
import { productRoleGrants } from "@marquekey/db/enterprise/roles";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { plans } from "@marquekey/db/plans";
import { productModes, products } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { prices } from "@marquekey/db/store-pricing";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import { and, eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("onboarding");
const harness = useHarness("onboarding");

const vendor = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  ...extra,
});

interface Progress {
  id: string | null;
  step: string;
  skipped: string[];
  template: string | null;
  product: { id: string; slug: string; name: string; saleMode: string; wentLiveAt: string | null } | null;
  completedAt: string | null;
  hasCompleted: boolean;
}

interface StepResult {
  progress: Progress;
  skippedSwitches: { switch: string; missing: string[] }[];
}

const save = (principal: TestPrincipal, step: string, input: object) =>
  harness.request(principal, "POST", `/v1/onboarding/steps/${step}`, input);

const skip = (principal: TestPrincipal, step: string) =>
  harness.request(principal, "POST", `/v1/onboarding/skip/${step}`);

const progressOf = async (principal: TestPrincipal) =>
  (await harness.request(principal, "GET", "/v1/onboarding")).json as Progress;

async function catalogOf(principal: TestPrincipal, productId: string) {
  return (await harness.request(principal, "GET", `/v1/products/${productId}/catalog`)).json as {
    features: { code: string; archived: boolean }[];
    limits: { code: string; archived: boolean }[];
  };
}

async function plansOf(principal: TestPrincipal, productId: string) {
  return (await harness.request(principal, "GET", `/v1/plans?productId=${productId}`)).json as {
    data: { slug: string; isSystem: boolean; features: string[]; limits: Record<string, number>; sellable: boolean }[];
  };
}

test("a vendor that never started sees the first step without a stored row", async () => {
  const principal = vendor();
  const progress = await progressOf(principal);
  expect(progress).toMatchObject({ id: null, step: "product", skipped: [], product: null, hasCompleted: false });
});

test("every step saves, the wizard resumes where it stopped and the last one completes it once", async () => {
  const principal = vendor();
  const product = await save(principal, "product", { name: "Acme Server", slug: "acme-server" });
  expect(product.status).toBe(200);
  expect((product.json as StepResult).progress).toMatchObject({
    step: "catalog",
    product: { slug: "acme-server", name: "Acme Server", saleMode: "sales_led" },
  });

  const resumed = await progressOf(principal);
  expect(resumed.step).toBe("catalog");
  expect(resumed.product?.slug).toBe("acme-server");
  const productId = resumed.product?.id as string;

  const catalog = await save(principal, "catalog", {
    template: "open-core",
    limits: [{ code: "projects", unit: "projects", label: "Projects" }],
  });
  expect(catalog.status).toBe(200);
  expect((catalog.json as StepResult).progress).toMatchObject({ step: "plans", template: "open-core" });
  expect((await catalogOf(principal, productId)).limits.map((limit) => limit.code).sort()).toEqual([
    "projects",
    "seats",
  ]);

  const planned = await save(principal, "plans", {
    plans: [
      {
        slug: "pro",
        name: "Pro",
        features: ["sso", "audit"],
        limits: { seats: 10 },
        maxActivations: 5,
        monthlyAmount: 4900,
      },
      { slug: "team", name: "Team", features: ["sso"], limits: { seats: 3 } },
    ],
  });
  expect(planned.status).toBe(200);
  expect((planned.json as StepResult).progress.step).toBe("sales");
  const created = (await plansOf(principal, productId)).data.filter((plan) => !plan.isSystem);
  expect(created.map((plan) => plan.slug).sort()).toEqual(["pro", "team"]);
  expect(created.find((plan) => plan.slug === "pro")).toMatchObject({
    features: ["audit", "sso"],
    limits: { seats: 10 },
  });
  const priced = await harness.db.select().from(prices).where(eq(prices.productId, productId));
  expect(priced.map((price) => price.monthlyAmount)).toEqual([4900]);

  const sales = await save(principal, "sales", { saleMode: "hybrid" });
  expect(sales.status).toBe(200);
  expect((sales.json as StepResult).progress).toMatchObject({ step: "payments", product: { saleMode: "hybrid" } });

  const payments = await save(principal, "payments", {});
  const done = (payments.json as StepResult).progress;
  expect(done).toMatchObject({ step: "done", skipped: [], hasCompleted: true });
  expect(done.completedAt).not.toBeNull();

  await save(principal, "payments", {});
  const completed = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, principal.vendorId), eq(events.action, "onboarding.completed")));
  expect(completed).toHaveLength(1);
  expect((await progressOf(principal)).step).toBe("product");
});

test("saving a step again is idempotent: plans and prices are updated, not duplicated", async () => {
  const principal = vendor();
  const productId = ((await save(principal, "product", { name: "Idem", slug: "idem" })).json as StepResult).progress
    .product?.id as string;
  await save(principal, "catalog", { template: "desktop" });
  const body = {
    plans: [{ slug: "pro", name: "Pro", features: ["pro"], limits: { devices: 2 }, monthlyAmount: 1000 }],
  };
  await save(principal, "plans", body);
  await save(principal, "plans", { plans: [{ ...body.plans[0], name: "Pro plus", monthlyAmount: 1500 }] });
  const own = (await plansOf(principal, productId)).data.filter((plan) => !plan.isSystem);
  expect(own).toHaveLength(1);
  expect(await harness.db.select().from(prices).where(eq(prices.productId, productId))).toMatchObject([
    { monthlyAmount: 1500 },
  ]);
  const again = await save(principal, "product", { name: "Idem renamed", slug: "idem" });
  expect((again.json as StepResult).progress.product?.name).toBe("Idem renamed");
  expect((again.json as StepResult).progress.step).toBe("sales");
});

test("skipping every step leaves the documented defaults", async () => {
  const principal = vendor();
  let last: StepResult | null = null;
  for (const step of ["product", "catalog", "plans", "sales", "payments"]) {
    const response = await skip(principal, step);
    expect(response.status).toBe(200);
    last = response.json as StepResult;
  }
  expect(last?.progress).toMatchObject({
    step: "done",
    skipped: ["product", "catalog", "plans", "sales", "payments"],
    template: "open-core",
    product: { slug: "my-product", name: "My product", saleMode: "sales_led" },
  });
  const productId = last?.progress.product?.id as string;
  const catalog = await catalogOf(principal, productId);
  expect(catalog.features.map((feature) => feature.code).sort()).toEqual(["audit", "rbac", "sso"]);
  expect(catalog.limits.map((limit) => limit.code)).toEqual(["seats"]);
  const pro = (await plansOf(principal, productId)).data.find((plan) => plan.slug === "pro");
  expect(pro).toMatchObject({ features: ["audit", "rbac", "sso"], limits: { seats: 25 } });
});

test("skipping the product step picks a free slug and skipping does not overwrite what already exists", async () => {
  const principal = vendor();
  await harness.request(principal, "POST", "/v1/products", { slug: "my-product", name: "Mine" });
  const skipped = (await skip(principal, "product")).json as StepResult;
  expect(skipped.progress.product?.slug).toBe("my-product-2");
  const productId = skipped.progress.product?.id as string;
  await harness.request(principal, "PUT", `/v1/products/${productId}/catalog`, {
    v: 1,
    features: [{ code: "own", labels: { en: "Own" } }],
    limits: [],
  });
  await skip(principal, "catalog");
  expect((await catalogOf(principal, productId)).features.map((feature) => feature.code)).toEqual(["own"]);
  await save(principal, "plans", { plans: [{ slug: "solo", name: "Solo", features: ["own"] }] });
  await skip(principal, "plans");
  expect((await plansOf(principal, productId)).data.filter((plan) => !plan.isSystem).map((plan) => plan.slug)).toEqual([
    "solo",
  ]);
});

test("a template adds its items and never archives what the product already had", async () => {
  const principal = vendor();
  const productId = ((await save(principal, "product", { name: "Add", slug: "add" })).json as StepResult).progress
    .product?.id as string;
  await save(principal, "catalog", { features: [{ code: "mine", label: "Mine" }] });
  await save(principal, "catalog", { template: "ai-on-prem" });
  const catalog = await catalogOf(principal, productId);
  expect(catalog.features.map((feature) => feature.code).sort()).toEqual(["fine_tuning", "inference", "mine"]);
  expect(catalog.features.every((feature) => !feature.archived)).toBe(true);
  expect(catalog.limits.map((limit) => limit.code).sort()).toEqual(["gpus", "requests_per_day"]);
});

test("the wizard rejects an unknown template, an empty catalog step and a step out of order", async () => {
  const principal = vendor();
  const early = await save(principal, "catalog", { template: "open-core" });
  expect(early.status).toBe(409);
  expect((early.json as { code: string }).code).toBe("onboarding_product_required");
  await save(principal, "product", { name: "Order", slug: "order" });
  expect((await save(principal, "catalog", { template: "nope" })).status).toBe(400);
  expect((await save(principal, "catalog", {})).status).toBe(400);
  expect((await save(principal, "sales", { saleMode: "hybrid" })).status).toBe(400);
  expect((await save(principal, "product", { name: "No slug" })).status).toBe(200);
  expect((await skip(principal, "plans")).status).toBe(400);
});

test("only a test mode session of an owner or admin saves; any member reads", async () => {
  const principal = vendor();
  expect((await save({ ...principal, mode: "live" }, "product", { name: "Live", slug: "live" })).status).toBe(422);
  for (const role of ["developer", "sales", "support", "viewer"] as const) {
    expect((await save({ ...principal, role }, "product", { name: "No", slug: "no" })).status).toBe(403);
    expect((await skip({ ...principal, role }, "product")).status).toBe(403);
    expect((await harness.request({ ...principal, role }, "GET", "/v1/onboarding")).status).toBe(200);
    expect((await harness.request({ ...principal, role }, "GET", "/v1/onboarding/templates")).status).toBe(200);
  }
  expect((await save({ ...principal, role: "admin" }, "product", { name: "Admin", slug: "admin" })).status).toBe(200);
  expect(await harness.db.select().from(products).where(eq(products.vendorId, principal.vendorId))).toHaveLength(1);
});

test("the cloud owner who deferred the second factor runs every step in test until the product went live", async () => {
  const principal = vendor();
  await harness.preparePrincipal(principal);
  const creator = await harness.createUser({ vendorId: principal.vendorId, role: "owner" });
  await harness.db
    .update(memberships)
    .set({ isVendorCreator: true })
    .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, creator.userId)));
  const deferred: TestPrincipal = { ...principal, role: "owner", userId: creator.userId, hasSecondFactor: false };
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
  try {
    expect((await save(deferred, "product", { name: "Deferred", slug: "deferred" })).status).toBe(200);
    expect((await save(deferred, "product", { name: "Deferred Server" })).status).toBe(200);
    expect((await save(deferred, "catalog", { template: "open-core" })).status).toBe(200);
    expect((await skip(deferred, "plans")).status).toBe(200);
    expect((await save(deferred, "sales", { saleMode: "hybrid" })).status).toBe(200);
    const done = await skip(deferred, "payments");
    expect(done.status).toBe(200);
    expect((done.json as StepResult).progress).toMatchObject({
      step: "done",
      product: { name: "Deferred Server", saleMode: "hybrid" },
    });
    expect((await save({ ...deferred, mode: "live" }, "product", { name: "Live", slug: "live" })).status).toBe(403);

    const productId = (done.json as StepResult).progress.product?.id as string;
    await harness.db
      .update(productModes)
      .set({ wentLiveAt: harness.clock.now() })
      .where(and(eq(productModes.productId, productId), eq(productModes.mode, "live")));
    const second = await save(deferred, "product", { name: "Second", slug: "second" });
    expect(second.status).toBe(200);
    const secondId = (second.json as StepResult).progress.product?.id as string;
    await harness.db
      .update(productModes)
      .set({ wentLiveAt: harness.clock.now() })
      .where(and(eq(productModes.productId, secondId), eq(productModes.mode, "live")));
    for (const response of [
      await save(deferred, "product", { name: "Renamed" }),
      await save(deferred, "catalog", { template: "open-core" }),
    ]) {
      expect([response.status, (response.json as { code: string }).code]).toEqual([403, "second_factor_required"]);
    }
    const [unchanged] = await harness.db.select().from(products).where(eq(products.id, secondId));
    expect(unchanged?.name).toBe("Second");
    expect((await save({ ...principal, role: "owner" }, "catalog", { template: "open-core" })).status).toBe(200);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  }
});

test("before go-live a product grant that only reads the wizard's product keeps its shared steps closed", async () => {
  const owner = vendor({ role: "owner" });
  const created = await save(owner, "product", { name: "Granted", slug: "granted" });
  const productId = (created.json as StepResult).progress.product?.id as string;
  expect((await skip(owner, "catalog")).status).toBe(200);
  expect((await skip(owner, "plans")).status).toBe(200);
  const admin: TestPrincipal = { ...owner, role: "admin" };
  await harness.request(admin, "GET", "/v1/me");
  await harness.db.insert(productRoleGrants).values({
    id: fixtureId(random, "prg_"),
    vendorId: owner.vendorId,
    productId,
    subjectKind: "user",
    subjectId: tenantUserId(owner.vendorId, "admin"),
    role: "viewer",
    createdBy: tenantUserId(owner.vendorId, "owner"),
  });
  for (const response of [
    await save(admin, "product", { name: "Renamed" }),
    await save(admin, "catalog", { template: "open-core" }),
    await save(admin, "sales", { saleMode: "hybrid" }),
  ]) {
    expect([response.status, (response.json as { code: string }).code]).toEqual([403, "forbidden"]);
  }
  const [unchanged] = await harness.db.select().from(products).where(eq(products.id, productId));
  expect([unchanged?.name, unchanged?.saleMode]).toEqual(["Granted", "sales_led"]);
  expect((await skip(admin, "product")).status).toBe(200);
  expect((await save(owner, "product", { name: "Renamed" })).status).toBe(200);
  expect((await progressOf(admin)).product).toMatchObject({ name: "Renamed", wentLiveAt: null });
});

test("the templates endpoint lists the catalog templates with their suggested plan", async () => {
  const response = await harness.request(vendor(), "GET", "/v1/onboarding/templates");
  const data = (response.json as { templates: { id: string; suggestedPlan: { code: string }; features: unknown[] }[] })
    .templates;
  expect(data.map((template) => template.id).sort()).toEqual(["ai-on-prem", "blank", "desktop", "open-core"]);
  expect(data.find((template) => template.id === "open-core")?.suggestedPlan.code).toBe("pro");
});

test("a vendor never reads another vendor's progress", async () => {
  const first = vendor();
  const second = vendor();
  await save(first, "product", { name: "First", slug: "first" });
  expect(await progressOf(second)).toMatchObject({ id: null, step: "product" });
  const own = await harness.db.select().from(plans).where(eq(plans.vendorId, second.vendorId));
  expect(own).toHaveLength(0);
});
