import { expect, test } from "bun:test";
import { pngOf, woff2Of } from "@marquekey/brand/fixtures";
import { brandAssets, brandPaletteTokens } from "@marquekey/db/brands";
import { events } from "@marquekey/db/events";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { COLOR_SCHEMES, DEFAULT_COLORS, THEME_TOKENS } from "./brand.palette.ts";
import { emailBrandOf, resolveBrand } from "./brand.service.ts";

const random = seededRandom("brand");
const harness = useHarness("brand");
const vendorId = fixtureId(random, "ven_");
const otherVendorId = fixtureId(random, "ven_");
const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "live",
  resellerId: null,
  ...extra,
});

interface BrandBody {
  id: string;
  name: string;
  palettes: Record<string, Record<string, string>>;
  assets: Record<string, { contentType: string; sha256: string; size: number } | null>;
  font: string | null;
  default: boolean;
}

const encode = (text: string) => Buffer.from(text).toString("base64");

function png(size = 64) {
  return Buffer.from(pngOf(200, 50, size)).toString("base64");
}

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#1d4ed8"/></svg>';

async function newBrand(as: TestPrincipal = owner(), body: Record<string, unknown> = {}) {
  const created = await harness.request(as, "POST", "/v1/brands", { name: "Acme", colors: DEFAULT_COLORS, ...body });
  expect(created.status).toBe(201);
  return created.json as BrandBody;
}

test("a brand is created with its palette derived for both color modes and a second one needs the license", async () => {
  const brand = await newBrand();
  expect(brand).toMatchObject({ name: "Acme", default: true, font: null });
  for (const scheme of COLOR_SCHEMES) {
    expect(Object.keys(brand.palettes[scheme] ?? {}).sort()).toEqual([...THEME_TOKENS].sort());
  }
  expect(brand.palettes.light).toMatchObject({ primary: DEFAULT_COLORS.light.primary });
  const stored = await harness.db.select().from(brandPaletteTokens).where(eq(brandPaletteTokens.brandId, brand.id));
  expect(stored).toHaveLength(THEME_TOKENS.length * 2);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
      ...harness.deps,
      marquekeyPublicKeys: [issuer.publicKey],
    });
    const again = await locked.request(owner(), "POST", "/v1/brands", { name: "Second", colors: DEFAULT_COLORS });
    expect(again.status).toBe(403);
    expect(again.json).toMatchObject({ code: "feature_not_licensed", capability: "brands.multiple" });
  } finally {
    await issuer.close();
  }
  const listed = await harness.request(owner(), "GET", "/v1/brands");
  expect((listed.json as { data: BrandBody[] }).data.map((item) => item.id)).toEqual([brand.id]);
  const recorded = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "brand.updated")));
  expect(recorded).toHaveLength(1);
});

test("colors with insufficient contrast give 422 with the failing pair and a suggestion that passes", async () => {
  const weak = { ...DEFAULT_COLORS, light: { ...DEFAULT_COLORS.light, foreground: "#9ca3af" } };
  const refused = await harness.request(owner({ vendorId: otherVendorId }), "POST", "/v1/brands", {
    name: "Weak",
    colors: weak,
  });
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({
    code: "brand_contrast_insufficient",
    failure: { scheme: "light", foreground: "foreground", background: "background", minimum: 4.5 },
  });
  const suggestion = (refused.json as { failure: { suggestion: string } }).failure.suggestion;
  const fixed = await harness.request(owner({ vendorId: otherVendorId }), "POST", "/v1/brands", {
    name: "Fixed",
    colors: { ...DEFAULT_COLORS, light: { ...DEFAULT_COLORS.light, foreground: suggestion } },
  });
  expect(fixed.status).toBe(201);
  const patched = await harness.request(
    owner({ vendorId: otherVendorId }),
    "PATCH",
    `/v1/brands/${(fixed.json as BrandBody).id}`,
    {
      colors: { ...DEFAULT_COLORS, dark: { ...DEFAULT_COLORS.dark, primary: "#1f2937" } },
    },
  );
  expect(patched.status).toBe(422);
  expect(patched.json).toMatchObject({
    code: "brand_contrast_insufficient",
    failure: { scheme: "dark", foreground: "primary", minimum: 3 },
  });
});

test("a brand is updated, its palette follows the colors and other vendors cannot see it", async () => {
  const brand = (await harness.request(owner(), "GET", "/v1/brands")).json as { data: BrandBody[] };
  const id = brand.data[0]?.id ?? "";
  const colors = { ...DEFAULT_COLORS, light: { ...DEFAULT_COLORS.light, primary: "#047857" } };
  const updated = await harness.request(owner(), "PATCH", `/v1/brands/${id}`, {
    name: "Acme Corp",
    colors,
    radius: 12,
    supportEmail: "help@acme.example",
    termsUrl: "https://acme.example/terms",
  });
  expect(updated.status).toBe(200);
  expect(updated.json).toMatchObject({ name: "Acme Corp", radius: 12, supportEmail: "help@acme.example" });
  expect((updated.json as BrandBody).palettes.light?.primary).toBe("#047857");
  const insecure = await harness.request(owner(), "PATCH", `/v1/brands/${id}`, {
    termsUrl: "http://acme.example/terms",
  });
  expect(insecure.status).toBe(400);
  const foreign = await harness.request(owner({ vendorId: fixtureId(random, "ven_") }), "GET", `/v1/brands/${id}`);
  expect(foreign.status).toBe(404);
});

test("the preview derives the palette and lists the failures without saving", async () => {
  const ok = await harness.request(owner(), "POST", "/v1/brands/preview", { colors: DEFAULT_COLORS });
  expect(ok.status).toBe(200);
  expect(ok.json).toMatchObject({ failures: [] });
  const weak = { ...DEFAULT_COLORS, dark: { ...DEFAULT_COLORS.dark, foreground: "#374151" } };
  const bad = await harness.request(owner(), "POST", "/v1/brands/preview", { colors: weak });
  expect(bad.status).toBe(200);
  expect((bad.json as { failures: { scheme: string }[] }).failures[0]?.scheme).toBe("dark");
});

test("only owners and admins manage the brand and an API key never does", async () => {
  expect((await harness.request(owner({ role: "sales" }), "GET", "/v1/brands")).status).toBe(403);
  expect((await harness.request(owner({ role: "admin" }), "GET", "/v1/brands")).status).toBe(200);
  const key = owner({ credential: "api_key", scopes: ["store:read", "store:write"] });
  expect((await harness.request(key, "GET", "/v1/brands")).status).toBe(403);
});

test("assets are stored in Postgres, replaced by kind and unsafe or oversized files are refused", async () => {
  const id = ((await harness.request(owner(), "GET", "/v1/brands")).json as { data: BrandBody[] }).data[0]?.id ?? "";
  const put = (kind: string, data: string) =>
    harness.request(owner(), "PUT", `/v1/brands/${id}/assets/${kind}`, { data });
  const light = await put("logo_light", png());
  expect(light.status).toBe(200);
  expect((light.json as BrandBody).assets.logo_light).toMatchObject({ contentType: "image/png" });
  const svg = await put("logo_dark", encode(SVG));
  expect((svg.json as BrandBody).assets.logo_dark).toMatchObject({ contentType: "image/svg+xml" });
  expect((await put("logo_light", encode(SVG))).status).toBe(200);
  const rows = await harness.db.select().from(brandAssets).where(eq(brandAssets.brandId, id));
  expect(rows.map((row) => row.kind).sort()).toEqual(["logo_dark", "logo_light"]);
  expect(rows.every((row) => row.size === row.bytes.length)).toBe(true);
  const script = await put(
    "logo_light",
    encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  );
  expect(script.status).toBe(422);
  expect(script.json).toMatchObject({ code: "asset_type_unsupported" });
  const handler = await put("logo_dark", encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'));
  expect(handler.status).toBe(422);
  const external = await put(
    "logo_dark",
    encode('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>'),
  );
  expect(external.status).toBe(422);
  expect((await put("logo_light", "not base64!!")).status).toBe(400);
  expect((await put("font_woff2", png())).status).toBe(422);
  expect((await put("favicon", Buffer.from("MZ binary").toString("base64"))).status).toBe(422);
  const stored = await harness.request(owner(), "GET", `/v1/brands/${id}/assets/logo_light`);
  expect(stored.status).toBe(200);
});

test("the size caps are settings", async () => {
  const id = ((await harness.request(owner(), "GET", "/v1/brands")).json as { data: BrandBody[] }).data[0]?.id ?? "";
  const put = (kind: string, data: string) =>
    harness.request(owner(), "PUT", `/v1/brands/${id}/assets/${kind}`, { data });
  expect((await put("logo_dark", png(500 * 1024))).status).toBe(200);
  expect((await put("logo_dark", png(513 * 1024))).status).toBe(422);
  expect((await put("favicon", png(65 * 1024))).status).toBe(422);
  expect((await put("favicon", png(60 * 1024))).status).toBe(200);
  await harness.db
    .insert(instanceSettings)
    .values({ key: "brand.maxFaviconKb", value: 4 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 4 } });
  const refused = await put("favicon", png(8 * 1024));
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "asset_too_large" });
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "brand.maxFaviconKb"));
  expect((await harness.request(owner(), "DELETE", `/v1/brands/${id}/assets/favicon`)).status).toBe(200);
  expect((await harness.request(owner(), "DELETE", `/v1/brands/${id}/assets/favicon`)).status).toBe(404);
});

test("a custom font needs its woff2 file and removing the file clears the choice", async () => {
  const id = ((await harness.request(owner(), "GET", "/v1/brands")).json as { data: BrandBody[] }).data[0]?.id ?? "";
  const without = await harness.request(owner(), "PATCH", `/v1/brands/${id}`, { font: "custom" });
  expect(without.status).toBe(400);
  const woff2 = Buffer.from(woff2Of()).toString("base64");
  expect((await harness.request(owner(), "PUT", `/v1/brands/${id}/assets/font_woff2`, { data: woff2 })).status).toBe(
    200,
  );
  const chosen = await harness.request(owner(), "PATCH", `/v1/brands/${id}`, { font: "custom" });
  expect(chosen.json).toMatchObject({ font: "custom" });
  const removed = await harness.request(owner(), "DELETE", `/v1/brands/${id}/assets/font_woff2`);
  expect(removed.json).toMatchObject({ font: null });
});

test("the store, the portal and emails read the brand of the vendor of the host", async () => {
  const product = await harness.request(owner({ mode: "test" }), "POST", "/v1/products", {
    slug: "brand-host",
    name: "Host",
  });
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId,
    productId: (product.json as { id: string }).id,
    mode: null,
    host: "shop.brand-test.example",
    source: "installer",
    verificationToken: "t",
    verifiedAt: FIXED_NOW,
  });
  const at = (path: string) => harness.request(null, "GET", `http://shop.brand-test.example${path}`);
  const css = await at("/brand/theme.css");
  expect(css.status).toBe(200);
  expect(css.text).toContain(':root,[data-color-scheme="light"]{color-scheme:light;');
  expect(css.text).toContain("--primary:#047857");
  expect(css.text).toContain('[data-color-scheme="dark"]{color-scheme:dark;');
  expect(css.text).toContain("--radius:0.75rem");
  const pub = await at("/v1/public/brand");
  expect(pub.json).toMatchObject({
    configured: true,
    name: "Acme Corp",
    assets: { logoLight: "/brand/assets/logo-light", logoDark: "/brand/assets/logo-dark", favicon: null, font: null },
  });
  const logo = await harness.app.request("http://shop.brand-test.example/brand/assets/logo-light");
  expect(logo.status).toBe(200);
  expect(logo.headers.get("content-type")).toBe("image/svg+xml");
  expect(logo.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
  expect((await at("/brand/assets/favicon")).status).toBe(404);
  const unknown = await harness.request(null, "GET", "http://unknown.brand-test.example/brand/theme.css");
  expect(unknown.status).toBe(404);
  const email = emailBrandOf(await resolveBrand(harness.db, vendorId));
  expect(email).toMatchObject({ name: "Acme Corp", hasLogo: true, colors: { button: "#047857" } });
});

test("a vendor without a brand shows its name with the neutral colors", async () => {
  const bare = fixtureId(random, "ven_");
  await harness.request(owner({ vendorId: bare }), "GET", "/v1/brands");
  const brand = await resolveBrand(harness.db, bare);
  expect(brand).toMatchObject({ configured: false, colors: DEFAULT_COLORS, font: "inter" });
});
