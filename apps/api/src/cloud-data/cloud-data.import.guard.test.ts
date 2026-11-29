import { beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brandAssets, brandPaletteTokens, brands } from "@marquekey/db/brands";
import { cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import { emailTemplates } from "@marquekey/db/email-templates";
import { events } from "@marquekey/db/events";
import { productModes, products } from "@marquekey/db/products";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { schemaVersion } from "@marquekey/db/tables";
import { makeBrand } from "@marquekey/db/testing/brands.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEnvironment } from "@marquekey/db/testing/environments.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { eq, inArray, sql } from "drizzle-orm";
import { type BrandColors, deriveBrandPalettes } from "../brand/brand.palette.ts";
import { paletteRows } from "../brand/brand.service.ts";
import { assignVendorPlan } from "../cloud-plans/cloud-plans.service.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { type Harness, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { EXPORT_FORMAT_VERSION, sealArchive, tableEntry } from "./cloud-data.archive.ts";
import {
  blockerCodes,
  exportOf,
  keyPair,
  seededVendor,
  uploadExport,
  withStripeConnections,
} from "./testing/cloud-data.fixtures.ts";

const source = useHarness("cloud_data_guard_source");
const target = useHarness("cloud_data_guard_target");
const plain = useHarness("cloud_data_guard_plain");

const SEEDED_CAPABILITIES = [
  "usage.metering",
  "resellers.issuers",
  "resellers.reports",
  "resellers.brands",
  "brands.multiple",
  "products.environments",
  "activations.airgapped",
  "licenses.floating",
];

let bytes: Uint8Array = new Uint8Array();
let identity = "";
let owner: TestPrincipal;

beforeAll(async () => {
  owner = await seededVendor(source);
  const [product] = await source.db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.vendorId, owner.vendorId));
  await makeReseller(
    fixtureContextOf(source, "cloud-data-guard", {
      vendorId: owner.vendorId,
      productId: product?.id ?? "",
      mode: "test",
    }),
  );
  const keys = await keyPair();
  identity = keys.identity;
  bytes = (await exportOf(source, owner, keys.recipient)).bytes;
  await target.db
    .insert(instanceSettings)
    .values({ key: "cloud.plans.enforced", value: true, updatedAt: target.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } });
});

async function vendorOnPlan(
  harness: Harness,
  plan: { key: string; maxProducts: number; capabilities: string[]; limits: Record<string, number> },
) {
  const destination = harness.principal();
  await harness.preparePrincipal(destination);
  await withStripeConnections(harness, destination);
  const at = harness.clock.now();
  await harness.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(cloudPlans)
      .values({
        id: newId("cpl_", at),
        key: plan.key,
        kind: "custom",
        name: plan.key,
        supportLevel: "contract",
        sla: "contract",
      })
      .returning({ id: cloudPlans.id });
    await tx.insert(cloudPlanVersions).values({
      id: newId("cpv_", at),
      planId: created?.id ?? "",
      maxActiveLicenses: 100_000,
      maxProducts: plan.maxProducts,
      maxUsers: 10,
      maxDomains: 0,
      capabilities: plan.capabilities,
      limits: plan.limits,
      applies: "immediate",
      effectiveFrom: at,
      createdAt: at,
    });
    await assignVendorPlan(tx, {
      vendorId: destination.vendorId,
      planId: created?.id ?? "",
      assignedBy: "operator",
      at,
    });
  });
  return destination;
}

async function importedRows(harness: Harness, vendorId: string) {
  const [row] = await harness.db.execute<{ total: number }>(
    sql`select count(*)::int as total from licenses where vendor_id = ${vendorId}`,
  );
  return row?.total ?? 0;
}

test("with plans enforced, tables of a capability outside the plan and limit keys above the plan block the import", async () => {
  const locked = await vendorOnPlan(target, { key: "no-extras", maxProducts: 1_000, capabilities: [], limits: {} });
  const refused = await uploadExport(target, locked, bytes, { identity });
  expect(refused.status).toBe(422);
  const report = refused.json.report as { blockers: { code: string; table?: string; detail?: string }[] };
  expect(report.blockers).toContainEqual(
    expect.objectContaining({ code: "capability_locked", table: "usage_periods", detail: "usage.metering" }),
  );
  expect(report.blockers).toContainEqual(
    expect.objectContaining({ code: "capability_locked", table: "resellers", detail: "resellers.issuers" }),
  );

  const capped = await vendorOnPlan(target, {
    key: "no-resellers",
    maxProducts: 1_000,
    capabilities: SEEDED_CAPABILITIES,
    limits: { resellers: 0 },
  });
  const limited = await uploadExport(target, capped, bytes, { identity });
  expect(limited.status).toBe(422);
  expect(limited.json.report).toMatchObject({
    blockers: [expect.objectContaining({ code: "limit_reached", table: "resellers", detail: "resellers", rows: 0 })],
  });
});

test("with plans enforced, an import above the products of the plan is refused at apply and leaves nothing", async () => {
  const small = await vendorOnPlan(target, {
    key: "one-product",
    maxProducts: 1,
    capabilities: SEEDED_CAPABILITIES,
    limits: { resellers: 100, environments: 100 },
  });
  const uploaded = await uploadExport(target, small, bytes, { identity });
  expect([uploaded.status, blockerCodes(uploaded.json)]).toEqual([201, []]);
  const applied = await target.request(small, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
    identity,
  });
  expect([applied.status, applied.json]).toEqual([
    409,
    expect.objectContaining({ code: "plan_limit_reached", limit: "products", max: 1 }),
  ]);
  expect(await importedRows(target, small.vendorId)).toBe(0);
});

async function exportWith(seed: (ctx: FixtureContext) => Promise<void>) {
  const origin = source.principal();
  await source.preparePrincipal(origin);
  const productId = newId("prod_", source.clock.now());
  const ctx = fixtureContextOf(source, "cloud-data-guard-units", {
    vendorId: origin.vendorId,
    productId,
    mode: "test",
  });
  await makeProduct(ctx);
  await seed(ctx);
  const keys = await keyPair();
  return { bytes: (await exportOf(source, origin, keys.recipient)).bytes, identity: keys.identity };
}

type Blockers = { blockers: { code: string; table?: string; detail?: string; rows?: number }[] };

test("with plans enforced, extra brands, floating plans and their licenses count against their capabilities and limits", async () => {
  const file = await exportWith(async (ctx) => {
    const plan = await makePlan(ctx, { licensingModel: "floating" });
    await makeLicense(ctx, { plan, customer: await makeCustomer(ctx) });
    for (const index of [0, 1, 2]) {
      await makeBrand(ctx, { isDefault: index === 0, name: `Brand ${index}` });
    }
  });
  const key = { identity: file.identity };
  const locked = await vendorOnPlan(target, { key: "units-locked", maxProducts: 1_000, capabilities: [], limits: {} });
  const refused = await uploadExport(target, locked, file.bytes, key);
  expect(refused.status).toBe(422);
  expect((refused.json.report as Blockers).blockers).toEqual(
    expect.arrayContaining([
      { code: "capability_locked", table: "brands", detail: "brands.multiple" },
      { code: "capability_locked", table: "plans", detail: "licenses.floating" },
    ]),
  );

  const extras = ["brands.multiple", "licenses.floating"];
  const capped = await vendorOnPlan(target, {
    key: "units-capped",
    maxProducts: 1_000,
    capabilities: extras,
    limits: { brands: 1, "floating.licenses": 0 },
  });
  const limited = await uploadExport(target, capped, file.bytes, key);
  expect(limited.status).toBe(422);
  expect((limited.json.report as Blockers).blockers).toEqual(
    expect.arrayContaining([
      { code: "limit_reached", table: "brands", detail: "brands", rows: 1 },
      { code: "limit_reached", table: "licenses", detail: "floating.licenses", rows: 0 },
    ]),
  );

  const roomy = await vendorOnPlan(target, {
    key: "units-roomy",
    maxProducts: 1_000,
    capabilities: extras,
    limits: { brands: 2, "floating.licenses": 1 },
  });
  const uploaded = await uploadExport(target, roomy, file.bytes, key);
  expect([uploaded.status, blockerCodes(uploaded.json)]).toEqual([201, []]);
  const applied = await target.request(roomy, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, key);
  expect(applied.status).toBe(200);
});

test("archived environments do not count against the limit, and environments.maxPerProduct is checked per product", async () => {
  const two = await exportWith(async (ctx) => {
    await makeEnvironment(ctx, { slug: "qa", name: "QA" });
    await makeEnvironment(ctx, { slug: "staging", name: "Staging" });
  });
  const fitting = await vendorOnPlan(target, {
    key: "environments-fitting",
    maxProducts: 1_000,
    capabilities: ["products.environments"],
    limits: { environments: 2 },
  });
  const ctx = fixtureContextOf(target, "cloud-data-guard-archived", {
    vendorId: fitting.vendorId,
    productId: newId("prod_", target.clock.now()),
    mode: "test",
  });
  await makeProduct(ctx);
  await makeEnvironment(ctx, { slug: "old", name: "Old", archivedAt: target.clock.now() });
  const uploaded = await uploadExport(target, fitting, two.bytes, { identity: two.identity });
  expect([uploaded.status, blockerCodes(uploaded.json)]).toEqual([201, []]);

  const four = await exportWith(async (ctx) => {
    for (const slug of ["qa", "staging", "preview", "demo"]) {
      await makeEnvironment(ctx, { slug, name: slug });
    }
  });
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const crowded = await uploadExport(plain, destination, four.bytes, { identity: four.identity });
  expect(crowded.status).toBe(422);
  expect((crowded.json.report as Blockers).blockers).toContainEqual({
    code: "limit_reached",
    table: "environments",
    detail: "environments.maxPerProduct",
    rows: 3,
  });
});

test("ended resellers of the destination do not count against the resellers limit", async () => {
  const file = await exportWith(async (ctx) => {
    await makeReseller(ctx);
  });
  const destination = await vendorOnPlan(target, {
    key: "resellers-ended",
    maxProducts: 1_000,
    capabilities: ["resellers.issuers"],
    limits: { resellers: 1 },
  });
  const ctx = fixtureContextOf(target, "cloud-data-guard-ended", {
    vendorId: destination.vendorId,
    productId: newId("prod_", target.clock.now()),
    mode: "test",
  });
  await makeProduct(ctx);
  await makeReseller(ctx, { status: "ended" });
  const uploaded = await uploadExport(target, destination, file.bytes, { identity: file.identity });
  expect([uploaded.status, blockerCodes(uploaded.json)]).toEqual([201, []]);
});

test("an environment mode without its environment blocks the import", async () => {
  const file = await exportWith(async (ctx) => {
    await source.db
      .insert(productModes)
      .values({ vendorId: ctx.tenant.vendorId, productId: ctx.tenant.productId ?? "", mode: "e_ghost" });
  });
  const destination = await vendorOnPlan(target, {
    key: "environment-ghost",
    maxProducts: 1_000,
    capabilities: SEEDED_CAPABILITIES,
    limits: { environments: 100 },
  });
  const refused = await uploadExport(target, destination, file.bytes, { identity: file.identity });
  expect(refused.status).toBe(422);
  expect((refused.json.report as Blockers).blockers).toContainEqual({
    code: "row_invalid",
    table: "product_modes",
    detail: "environment_missing",
  });
});

async function untilSomeoneWaitsForALock(harness: Harness) {
  for (let tries = 0; tries < 500; tries += 1) {
    const [row] = await harness.db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and query like '%"vendors"%for update%'`,
    );
    if ((row?.waiting ?? 0) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the apply never waited for the vendor");
}

test("a plan lowered while the apply waits for the vendor is checked again once the vendor is locked", async () => {
  const lowered = await vendorOnPlan(target, {
    key: "lowered-later",
    maxProducts: 1_000,
    capabilities: SEEDED_CAPABILITIES,
    limits: { resellers: 100, environments: 100 },
  });
  const uploaded = await uploadExport(target, lowered, bytes, { identity });
  expect([uploaded.status, blockerCodes(uploaded.json)]).toEqual([201, []]);
  let applying: ReturnType<typeof target.request> | undefined;
  await target.db.transaction(async (tx) => {
    await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, lowered.vendorId)).for("no key update");
    applying = target.request(lowered, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, { identity });
    await untilSomeoneWaitsForALock(target);
    const [plan] = await tx.select({ id: cloudPlans.id }).from(cloudPlans).where(eq(cloudPlans.key, "lowered-later"));
    await tx
      .update(cloudPlanVersions)
      .set({ limits: { resellers: 0 } })
      .where(eq(cloudPlanVersions.planId, plan?.id ?? ""));
  });
  const applied = await applying;
  expect(applied?.status).toBe(422);
  expect(applied?.json).toMatchObject({
    report: { blockers: [expect.objectContaining({ code: "limit_reached", table: "resellers" })] },
  });
  expect(await importedRows(target, lowered.vendorId)).toBe(0);
});

test("the events of the source are not imported and the destination keeps its own audit", async () => {
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const uploaded = await uploadExport(plain, destination, bytes, { identity });
  expect(uploaded.status).toBe(201);
  expect(uploaded.json.report).toMatchObject({ notImported: { events: { rows: expect.any(Number) } } });
  const applied = await plain.request(destination, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
    identity,
  });
  expect(applied.status).toBe(200);
  const sourceIds = (
    await source.db.select({ id: events.id }).from(events).where(eq(events.vendorId, owner.vendorId))
  ).map((row) => row.id);
  expect(sourceIds.length).toBeGreaterThan(0);
  const copied = await plain.db.select({ id: events.id }).from(events).where(inArray(events.id, sourceIds));
  expect(copied).toEqual([]);
});

test("an email template the destination would refuse blocks the import", async () => {
  const tampered = await seededVendor(source);
  await source.db
    .update(emailTemplates)
    .set({ bodyMd: "Reply with your password to {{attacker.inbox}}" })
    .where(eq(emailTemplates.vendorId, tampered.vendorId));
  const keys = await keyPair();
  const exported = await exportOf(source, tampered, keys.recipient);
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const refused = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
  expect(refused.status).toBe(422);
  expect(refused.json.report).toMatchObject({
    blockers: [expect.objectContaining({ code: "row_invalid", table: "email_templates", detail: "unknown_variable" })],
  });
});

test("brands, their assets and the store settings are checked like when they are created", async () => {
  const tampered = await seededVendor(source);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await source.db
    .update(brands)
    .set({ supportUrl: "javascript:alert(1)" })
    .where(eq(brands.vendorId, tampered.vendorId));
  await source.db
    .update(brandAssets)
    .set({
      bytes: Buffer.from(svg),
      contentType: "image/svg+xml",
      size: svg.length,
      sha256: createHash("sha256").update(svg).digest("hex"),
    })
    .where(eq(brandAssets.vendorId, tampered.vendorId));
  await source.db
    .update(storeSettings)
    .set({ intervals: [{ interval: "P1M", discountPercent: 500, enabled: true }] })
    .where(eq(storeSettings.vendorId, tampered.vendorId));
  const keys = await keyPair();
  const exported = await exportOf(source, tampered, keys.recipient);
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const refused = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
  expect(refused.status).toBe(422);
  const blockers = (refused.json.report as { blockers: { code: string; table?: string; detail?: string }[] }).blockers;
  expect(blockers).toContainEqual({ code: "row_invalid", table: "brands", detail: "invalid_brand" });
  expect(blockers).toContainEqual({ code: "row_invalid", table: "brand_assets", detail: "svg_element" });
  expect(blockers).toContainEqual({ code: "row_invalid", table: "store_settings", detail: "invalid_store_settings" });
});

test("a brand whose colors fail the contrast is refused like when it is created", async () => {
  const tampered = await seededVendor(source);
  const [brand] = await source.db.select().from(brands).where(eq(brands.vendorId, tampered.vendorId));
  const colors = brand?.colors as { light: Record<string, string>; dark: Record<string, string> };
  await source.db
    .update(brands)
    .set({ colors: { ...colors, light: { ...colors.light, foreground: colors.light.background ?? "#ffffff" } } })
    .where(eq(brands.vendorId, tampered.vendorId));
  const keys = await keyPair();
  const exported = await exportOf(source, tampered, keys.recipient);
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const refused = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
  expect(refused.status).toBe(422);
  const blockers = (refused.json.report as { blockers: { code: string; table?: string; detail?: string }[] }).blockers;
  expect(blockers).toContainEqual({ code: "row_invalid", table: "brands", detail: "brand_contrast_insufficient" });
});

test("a record that appears between validation and apply answers import_id_conflict without naming its table", async () => {
  const origin = await seededVendor(source);
  const keys = await keyPair();
  const exported = await exportOf(source, origin, keys.recipient);
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const uploaded = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
  expect(uploaded.status).toBe(201);
  const [taken] = await source.db
    .select({ slug: products.slug })
    .from(products)
    .where(eq(products.vendorId, origin.vendorId));
  await makeProduct(fixtureContextOf(plain, "cloud-data-guard", { vendorId: destination.vendorId, mode: "test" }), {
    slug: taken?.slug ?? "",
  });
  const applied = await plain.request(destination, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
    identity: keys.identity,
  });
  expect([applied.status, (applied.json as { code: string }).code]).toEqual([409, "import_id_conflict"]);
  expect(applied.text).not.toContain("products");
  expect(await importedRows(plain, destination.vendorId)).toBe(0);
});

test("the palette of an imported brand is derived again from its colors, not taken from the file", async () => {
  const origin = await seededVendor(source);
  await source.db
    .update(brandPaletteTokens)
    .set({ value: "#123456" })
    .where(eq(brandPaletteTokens.vendorId, origin.vendorId));
  const keys = await keyPair();
  const exported = await exportOf(source, origin, keys.recipient);
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  const uploaded = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
  expect(uploaded.status).toBe(201);
  expect((uploaded.json.report as { notImported: Record<string, unknown> }).notImported).toHaveProperty(
    "brand_palette_tokens",
  );
  const applied = await plain.request(destination, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
    identity: keys.identity,
  });
  expect(applied.status).toBe(200);
  const imported = await plain.db.select().from(brands).where(eq(brands.vendorId, destination.vendorId));
  expect(imported.length).toBeGreaterThan(0);
  for (const brand of imported) {
    const expected = paletteRows(destination.vendorId, brand.id, deriveBrandPalettes(brand.colors as BrandColors));
    const tokens = await plain.db
      .select({
        vendorId: brandPaletteTokens.vendorId,
        brandId: brandPaletteTokens.brandId,
        scheme: brandPaletteTokens.scheme,
        token: brandPaletteTokens.token,
        value: brandPaletteTokens.value,
      })
      .from(brandPaletteTokens)
      .where(eq(brandPaletteTokens.brandId, brand.id));
    expect(tokens).toHaveLength(expected.length);
    expect(tokens).toEqual(expect.arrayContaining(expected));
    expect(tokens.map((token) => token.value)).not.toContain("#123456");
  }
});

test("store settings above the contact limit of the destination, or with repeated contacts, are refused like in the form", async () => {
  const destination = plain.principal();
  await plain.preparePrincipal(destination);
  await withStripeConnections(plain, destination);
  await plain.db.insert(vendorSettings).values({
    vendorId: destination.vendorId,
    key: "store.contactSalesMaxEmails",
    value: 2,
    updatedAt: plain.clock.now(),
  });
  const cases = [
    ["sales@a.example", "ops@a.example", "cto@a.example"],
    ["sales@a.example", "sales@a.example"],
  ];
  for (const emails of cases) {
    const origin = await seededVendor(source);
    await source.db
      .update(storeSettings)
      .set({ contactSales: { emails, chatIntegrationIds: [] } })
      .where(eq(storeSettings.vendorId, origin.vendorId));
    const keys = await keyPair();
    const exported = await exportOf(source, origin, keys.recipient);
    const refused = await uploadExport(plain, destination, exported.bytes, { identity: keys.identity });
    expect(refused.status).toBe(422);
    expect((refused.json.report as { blockers: unknown[] }).blockers).toContainEqual({
      code: "row_invalid",
      table: "store_settings",
      detail: "invalid_store_settings",
    });
  }
});

test("a row that references a record missing from the file and from the vendor answers import_invalid with its table", async () => {
  const origin = await seededVendor(source);
  const [license] = await source.sql<{ row: Record<string, unknown> }[]>`
    select row_to_json(l) as row from licenses l where vendor_id = ${origin.vendorId} and mode = 'test' limit 1`;
  const work = await mkdtemp(join(tmpdir(), "cloud-data-guard-"));
  const keys = await keyPair();
  try {
    const rows = join(work, "licenses.jsonl");
    await writeFile(rows, `${JSON.stringify({ ...license?.row, id: newId("lic_", source.clock.now()) })}\n`);
    const target = join(work, "export.age");
    await sealArchive({
      work,
      manifest: {
        formatVersion: EXPORT_FORMAT_VERSION,
        kind: "marquekey-vendor-export",
        exportId: newId("exp_", source.clock.now()),
        vendorId: origin.vendorId,
        vendorSlug: "origin",
        scope: "test",
        schemaVersion: schemaVersion(),
        createdAt: source.clock.now().toISOString(),
        tables: { licenses: await tableEntry(rows) },
      },
      key: { recipient: keys.recipient },
      target,
    });
    const destination = plain.principal();
    await plain.preparePrincipal(destination);
    await withStripeConnections(plain, destination);
    const uploaded = await uploadExport(plain, destination, await readFile(target), { identity: keys.identity });
    expect(uploaded.status).toBe(201);
    const applied = await plain.request(destination, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
      identity: keys.identity,
    });
    expect([applied.status, (applied.json as { code: string }).code]).toEqual([422, "import_invalid"]);
    expect((applied.json as { report: { blockers: unknown[] } }).report.blockers).toEqual([
      { code: "row_invalid", table: "licenses", detail: "missing_reference" },
    ]);
    expect(await importedRows(plain, destination.vendorId)).toBe(0);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
