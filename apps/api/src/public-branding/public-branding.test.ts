import { expect, test } from "bun:test";
import { brandingV1Schema } from "@marquekey/contracts/public";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { useHarness } from "../infra/testing.ts";
import { publicShop, setBrandContact } from "../links/testing/links.fixtures.ts";

const harness = useHarness("public_branding");
const vendorId = fixtureId(seededRandom("public_branding"), "ven_");

async function branding(shop: Awaited<ReturnType<typeof publicShop>>, query = "") {
  const response = await shop.get(`/v1/public/products/${shop.slug}/branding?mode=test${query}`);
  expect(response.status).toBe(200);
  return brandingV1Schema.parse(response.json);
}

test("the branding has the name, colors, links and no text until one is overridden", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true, contactSalesEnabled: true });
  await setBrandContact(harness, shop.owner, { supportUrl: "https://acme.example/support" });
  const result = await branding(shop);
  expect(result.name).toBe("Acme");
  expect(result.links.supportUrl).toBe("https://acme.example/support");
  expect(result.links.storeUrl).toBe(`http://${shop.host}/test/${shop.slug}`);
  expect(result.links.salesContactUrl).toBe(`http://${shop.host}/test/${shop.slug}/contact`);
  expect(result.logos).toEqual({ light: null, dark: null, favicon: null });
  expect(Object.values(result.texts)).toEqual(["", "", "", "", ""]);
});

test("an overridden SDK text reaches the branding, product text wins and the default language fills the gaps", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const put = (key: string, locale: string, value: string, productId: string | null) =>
    harness.request(shop.owner, "PUT", `/v1/text-overrides/${key}`, { locale, productId, value });
  await put("sdk.expired", "en", "Vendor expired", null);
  await put("sdk.expired", "en", "Product expired", shop.productId);
  await put("sdk.grace", "es", "Gracia", null);
  const english = await branding(shop, "&locale=en");
  expect(english.locale).toBe("en");
  expect(english.texts["sdk.expired"]).toBe("Product expired");
  expect(english.texts["sdk.grace"]).toBe("");
  const spanish = await branding(shop, "&locale=es");
  expect(spanish.texts["sdk.grace"]).toBe("Gracia");
  expect(spanish.texts["sdk.expired"]).toBe("Product expired");
  const portuguese = await branding(shop, "&locale=pt-BR");
  expect(portuguese.locale).toBe("pt-BR");
  expect(portuguese.texts["sdk.expired"]).toBe("Product expired");
  expect(portuguese.texts["sdk.grace"]).toBe("");
});

test("the branding is cached with an etag and an unknown product is not found", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const first = await shop.get(`/v1/public/products/${shop.slug}/branding?mode=test`);
  expect(first.headers.get("vary")).toContain("x-store-mode");
  const etag = first.headers.get("etag");
  expect(etag).not.toBeNull();
  const again = await shop.get(`/v1/public/products/${shop.slug}/branding?mode=test`, {
    "if-none-match": etag ?? "",
  });
  expect(again.status).toBe(304);
  expect((await shop.get(`/v1/public/products/nope/branding?mode=test`)).status).toBe(404);
});

test("a browser of any origin can read the branding and its preflight is answered", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true });
  const path = `/v1/public/products/${shop.slug}/branding?mode=test`;
  const read = await shop.get(path, { origin: "https://app.customer.example" });
  expect(read.status).toBe(200);
  expect(read.headers.get("access-control-allow-origin")).toBe("*");
  expect(read.headers.get("access-control-expose-headers")).toContain("etag");
  expect(read.headers.get("access-control-allow-credentials")).toBeNull();
  const preflight = await harness.request(null, "OPTIONS", `http://${shop.host}${path}`, undefined, {
    headers: {
      origin: "https://app.customer.example",
      "access-control-request-method": "GET",
      "access-control-request-headers": "if-none-match",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
  expect(preflight.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("if-none-match");
  const other = await shop.get(`/v1/public/products/${shop.slug}/catalog`, { origin: "https://app.customer.example" });
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
});

test("a vendor without a verified host gets its branding on the public host by product id", async () => {
  const shop = await publicShop(harness, vendorId, { storeEnabled: true, contactSalesEnabled: true });
  const response = await harness.request(
    null,
    "GET",
    `http://localhost/v1/public/products/${shop.productId}/branding?mode=test`,
  );
  expect(response.status).toBe(200);
  const result = brandingV1Schema.parse(response.json);
  expect(result.links.storeUrl).toStartWith("http://localhost/test/s/");
  const unknown = await harness.request(null, "GET", "http://localhost/v1/public/products/prod_missing/branding");
  expect(unknown.status).toBe(404);
});
