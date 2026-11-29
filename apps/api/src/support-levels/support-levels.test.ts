import { expect, test } from "bun:test";
import { supportLevels } from "@marquekey/db/store-pricing";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { SUPPORT_LEVEL_TEMPLATE } from "@marquekey/i18n/support-levels";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { ownerOf, storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { seedSupportLevels } from "./support-levels.service.ts";

const harness = useHarness("support_levels");
const vendorId = fixtureId(seededRandom("support_levels"), "ven_");

interface LevelBody {
  id: string;
  slug: string;
  rank: number;
  labels: Record<string, string>;
  content: Record<string, { channels: string; firstResponse: unknown; includes: string[] }>;
  monthlyAmount: number | null;
  archivedAt: string | null;
}

async function seeded() {
  const product = await storeProduct(harness, vendorId);
  const scope = { vendorId, productId: product.productId, mode: "test" };
  await harness.db.transaction((tx) => seedSupportLevels(tx, scope, harness.clock.now()));
  return product;
}

test("the template seeds five levels in three languages and seeding twice adds nothing", async () => {
  const { owner, productId } = await seeded();
  const scope = { vendorId, productId, mode: "test" };
  await harness.db.transaction((tx) => seedSupportLevels(tx, scope, harness.clock.now()));
  const listed = await harness.request(owner, "GET", `/v1/support-levels?productId=${productId}`);
  const levels = (listed.json as { data: LevelBody[] }).data.sort((a, b) => a.rank - b.rank);
  expect(levels.map((level) => level.slug)).toEqual(["community", "standard", "priority", "business", "enterprise"]);
  for (const level of levels) {
    expect(Object.keys(level.labels).sort()).toEqual(["en", "es", "pt-BR"]);
    expect(Object.keys(level.content).sort()).toEqual(["en", "es", "pt-BR"]);
    expect(level.content.es?.includes.length).toBeGreaterThan(0);
  }
  expect(levels[0]).toMatchObject({ rank: 0, monthlyAmount: 0 });
  expect(levels.slice(1).every((level) => level.monthlyAmount === null)).toBe(true);
  expect(SUPPORT_LEVEL_TEMPLATE).toHaveLength(5);
});

test("a level is created, renamed, priced and archived but the free level stays", async () => {
  const { owner, productId } = await seeded();
  const created = await harness.request(owner, "POST", "/v1/support-levels", {
    productId,
    slug: "gold",
    rank: 5,
    labels: { en: "Gold" },
    monthlyAmount: 20_000,
  });
  expect(created.status).toBe(201);
  const gold = created.json as LevelBody;
  const edited = await harness.request(owner, "PATCH", `/v1/support-levels/${gold.id}`, {
    labels: { en: "Gold", es: "Oro" },
    monthlyAmount: 25_000,
  });
  expect(edited.json).toMatchObject({ labels: { en: "Gold", es: "Oro" }, monthlyAmount: 25_000 });
  const archived = await harness.request(owner, "POST", `/v1/support-levels/${gold.id}/archive`);
  expect((archived.json as LevelBody).archivedAt).not.toBeNull();
  const community = (
    await harness.db
      .select()
      .from(supportLevels)
      .where(and(eq(supportLevels.productId, productId), eq(supportLevels.key, "community")))
  )[0];
  const refused = await harness.request(owner, "POST", `/v1/support-levels/${community?.id}/archive`);
  expect(refused.status).toBe(400);
  const paid = await harness.request(owner, "PATCH", `/v1/support-levels/${community?.id}`, { monthlyAmount: 100 });
  expect(paid.status).toBe(400);
});

test("keys and live ranks are unique", async () => {
  const { owner, productId } = await seeded();
  const post = (slug: string, rank: number) =>
    harness.request(owner, "POST", "/v1/support-levels", { productId, slug, rank, labels: { en: slug } });
  expect((await post("standard", 9)).json).toMatchObject({ code: "support_level_exists" });
  expect((await post("fresh", 1)).status).toBe(400);
  expect((await post("fresh", 9)).status).toBe(201);
});

test("a level a plan includes cannot be archived", async () => {
  const { owner, productId, planId } = await seeded();
  const put = await harness.request(owner, "PUT", `/v1/plans/${planId}/store-terms`, {
    allowsOffline: false,
    offlineMinInterval: null,
    includedSupportLevel: "standard",
    perpetualIncludedInstances: null,
  });
  expect(put.status).toBe(200);
  const standard = (
    await harness.db
      .select()
      .from(supportLevels)
      .where(and(eq(supportLevels.productId, productId), eq(supportLevels.key, "standard")))
  )[0];
  const refused = await harness.request(owner, "POST", `/v1/support-levels/${standard?.id}/archive`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "support_level_in_use" });
});

test("the levels of a product are capped by the setting", async () => {
  const { owner, productId } = await seeded();
  const changed = await harness.request(owner, "PATCH", "/v1/settings", {
    changes: [{ name: "store.maxSupportLevelsPerProduct", value: 5 }],
  });
  expect(changed.status).toBe(200);
  const refused = await harness.request(owner, "POST", "/v1/support-levels", {
    productId,
    slug: "extra",
    rank: 9,
    labels: { en: "Extra" },
  });
  expect(refused.status).toBe(400);
  expect(refused.json).toMatchObject({ code: "invalid_request", limit: 5 });
  const viewer = ownerOf(vendorId, { role: "viewer" });
  const forbidden = await harness.request(viewer, "POST", "/v1/support-levels", {
    productId,
    slug: "other",
    rank: 10,
    labels: { en: "Other" },
  });
  expect(forbidden.status).toBe(403);
});
