import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { publicShop } from "../links/testing/links.fixtures.ts";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";

const harness = useHarness("text_overrides");
const random = seededRandom("text_overrides");
const vendorId = fixtureId(random, "ven_");

interface Listed {
  maxCharacters: number;
  keys: { textKey: string; overrides: { locale: string; value: string }[] }[];
}

test("the closed list of keys is served and an unknown key is rejected", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const listed = await harness.request(shop.owner, "GET", "/v1/text-overrides");
  expect(listed.status).toBe(200);
  const keys = (listed.json as Listed).keys.map((entry) => entry.textKey);
  expect(keys).toContain("store.headline");
  expect(keys).toContain("sdk.unlicensed");
  const unknown = await harness.request(shop.owner, "PUT", "/v1/text-overrides/store.unknown", {
    locale: "en",
    productId: null,
    value: "x",
  });
  expect(unknown.status).toBe(400);
});

test("a text is saved per key and language, replaced in place and reset", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const body = { locale: "es", productId: null, value: "Headline for your team" };
  expect((await harness.request(shop.owner, "PUT", "/v1/text-overrides/store.headline", body)).status).toBe(200);
  expect(
    (await harness.request(shop.owner, "PUT", "/v1/text-overrides/store.headline", { ...body, value: "Otro" })).status,
  ).toBe(200);
  const listed = (await harness.request(shop.owner, "GET", "/v1/text-overrides")).json as Listed;
  expect(listed.keys.find((entry) => entry.textKey === "store.headline")?.overrides).toMatchObject([
    { locale: "es", value: "Otro" },
  ]);
  const reset = await harness.request(shop.owner, "DELETE", "/v1/text-overrides/store.headline?locale=es");
  expect(reset.status).toBe(200);
  const after = (await harness.request(shop.owner, "GET", "/v1/text-overrides")).json as Listed;
  expect(after.keys.find((entry) => entry.textKey === "store.headline")?.overrides).toEqual([]);
});

test("a value over the setting is rejected and only brand managers write", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const tooLong = await harness.request(shop.owner, "PUT", "/v1/text-overrides/store.footer", {
    locale: "en",
    productId: null,
    value: "x".repeat(2_001),
  });
  expect(tooLong.status).toBe(400);
  const viewer = { ...shop.owner, role: "viewer" as const };
  const denied = await harness.request(viewer, "PUT", "/v1/text-overrides/store.footer", {
    locale: "en",
    productId: null,
    value: "x",
  });
  expect(denied.status).toBe(403);
});

test("the public brand carries the texts of the store and falls back to the default language", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const put = (locale: string, value: string, productId: string | null = null) =>
    harness.request(shop.owner, "PUT", "/v1/text-overrides/store.headline", { locale, productId, value });
  await put("en", "English for all");
  await put("es", "Spanish for the product", shop.productId);
  const texts = async (locale: string) =>
    ((await shop.get(`/v1/public/brand`, { "accept-language": locale })).json as { texts: Record<string, string> })
      .texts;
  expect((await texts("es"))["store.headline"]).toBe("Spanish for the product");
  expect((await texts("pt-BR"))["store.headline"]).toBe("English for all");
  expect((await texts("en"))["store.headline"]).toBe("English for all");
});

async function portalSite() {
  const id = fixtureId(random, "ven_");
  const product = await storeProduct(harness, id, { storeEnabled: true, portalEnabled: true });
  const [vendor] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, id));
  const slug = (
    (await harness.request(product.owner, "GET", `/v1/products/${product.productId}`)).json as { slug: string }
  ).slug;
  const put = (value: string, productId: string | null) =>
    harness.request(product.owner, "PUT", "/v1/text-overrides/portal.closed", { locale: "en", productId, value });
  const closedText = async (root: string, ref?: string) => {
    const query = ref === undefined ? "" : `?product=${encodeURIComponent(ref)}`;
    const response = await harness.request(
      null,
      "GET",
      `http://localhost${root}/p/${vendor?.slug}/v1/public/brand${query}`,
    );
    expect(response.status).toBe(200);
    return (response.json as { texts: Record<string, string> }).texts["portal.closed"];
  };
  return { ...product, slug, put, closedText };
}

test("on a portal of the vendor the text of the product asked for wins and anything else falls back to the vendor's", async () => {
  const mine = await portalSite();
  const theirs = await portalSite();
  expect((await mine.put("Closed for every product", null)).status).toBe(200);
  expect((await mine.put("Closed for this product", mine.productId)).status).toBe(200);
  expect((await theirs.put("Closed for their product", theirs.productId)).status).toBe(200);
  for (const root of ["/test", ""]) {
    expect(await mine.closedText(root, mine.slug)).toBe("Closed for this product");
    expect(await mine.closedText(root, mine.productId)).toBe("Closed for this product");
    expect(await mine.closedText(root)).toBe("Closed for every product");
    expect(await mine.closedText(root, "no-such-product")).toBe("Closed for every product");
    expect(await mine.closedText(root, theirs.slug)).toBe("Closed for every product");
    expect(await mine.closedText(root, theirs.productId)).toBe("Closed for every product");
  }
  expect(await theirs.closedText("/test", theirs.slug)).toBe("Closed for their product");
  expect(await theirs.closedText("/test")).toBe("");
});
