import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  type BrandingV1,
  brandingV1Schema,
  type CatalogV1,
  type CloudPlansV1,
  catalogV1Schema,
  cloudPlansV1Schema,
  type ProductPackageV1,
  PUBLIC_CONTRACTS,
  type PublicContractName,
  type PublicLinksV1,
  portalUrls,
  productPackageV1Schema,
  publicContractJsonSchema,
  publicLinksV1Schema,
  storeUrls,
} from "./index.ts";

const SNAPSHOTS = join(import.meta.dir, "__snapshots__");
const ULID = "01JB7Q2M4X8Z3D5F6G7H9JKMNP";
const ROOT_KEY = `mk_pub_live_${"Wv1XzTXIBXz".repeat(240)}AAAAAQ`;

async function readSnapshot(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(SNAPSHOTS, `${name}.json`), "utf8"));
}

const LINKS: PublicLinksV1 = {
  schema: "publicLinks.v1",
  storeUrl: "https://store.acme.com",
  portalUrl: "https://portal.acme.com",
  buyUrl: "https://store.acme.com/acme-server/buy",
  trialUrl: null,
  salesContactUrl: "https://store.acme.com/acme-server/contact",
  supportUrl: null,
  trialDays: 14,
  upgradeUrls: { sso: "https://store.acme.com/acme-server/buy?feature=sso" },
};

const CATALOG: CatalogV1 = {
  schema: "catalog.v1",
  product: { slug: "acme-server", name: "Acme Server" },
  currency: "usd",
  intervals: [
    { key: "P1M", months: 1, discountPercent: 0 },
    { key: "P1Y", months: 12, discountPercent: 20 },
  ],
  plans: [
    {
      slug: "business",
      name: "Business",
      description: null,
      features: [{ key: "sso", label: "Single sign-on" }],
      limits: [
        { key: "seats", label: "Seats", value: 50 },
        { key: "sso.users", label: "SSO users", value: null },
      ],
      prices: { P1M: 9_900, P1Y: null },
      oncePrice: 99_000,
      includedSupportLevel: "community",
      contactSalesOnly: false,
      buyUrl: "https://store.acme.com/acme-server/buy?plan=business",
    },
  ],
  addons: [
    {
      id: `add_${ULID}`,
      kind: "limit",
      label: "Extra seats",
      limitKey: "seats",
      unitMonthly: 500,
      unitOnce: null,
      maxUnits: 100,
      requiresFeature: null,
    },
  ],
  supportLevels: [
    {
      key: "community",
      rank: 0,
      name: "Community",
      channels: ["Forum"],
      responseTime: null,
      includes: [],
      monthlyAmount: null,
    },
  ],
};

const PALETTE = { primary: "#1f6feb", accent: "#e3b341", background: "#ffffff", foreground: "#0d1117" };
const BRANDING: BrandingV1 = {
  schema: "branding.v1",
  locale: "es",
  name: "Acme",
  colors: { light: PALETTE, dark: PALETTE },
  logos: { light: "https://cdn.acme.com/logo.svg", dark: null, favicon: null },
  links: { storeUrl: null, portalUrl: "https://portal.acme.com", supportUrl: null, salesContactUrl: null },
  texts: {
    "sdk.expired": "Your license expired.",
    "sdk.grace": "Your license is in its grace period.",
    "sdk.featureNotLicensed": "Not included in your plan.",
    "sdk.instanceLimitReached": "No instances left.",
    "sdk.unlicensed": "No license installed.",
  },
};

const CLOUD_PLANS: CloudPlansV1 = {
  measuredAt: "2026-11-03T01:49:49.656Z",
  data: [
    {
      planKey: "starter",
      name: "Starter",
      isSelfService: true,
      supportLevel: "email_72h",
      sla: "none",
      limits: { activeLicenses: 1_000, products: 3, users: 5, domains: 2 },
      capabilities: ["resellers.issuers"],
      poweredBy: true,
      customDomains: false,
      prices: [{ interval: "month", currency: "usd", amount: 4_900 }],
    },
  ],
};

const PRODUCT_PACKAGE: ProductPackageV1 = {
  v: 1,
  productId: `prod_${ULID}`,
  slug: "acme-server",
  name: "Acme Server",
  defaultLocale: "en",
  mode: "live",
  generatedAt: "2026-01-01T00:00:00.000Z",
  catalog: {
    v: 1,
    product: "acme-server",
    features: [{ code: "sso", labels: { en: "Single sign-on", es: "Inicio de sesión único" }, sellable: true }],
    limits: [{ code: "sso.users", featureCode: "sso", unit: "users", labels: { en: "SSO users" } }],
    metadataSchema: { type: "object", properties: { region: { type: "string" } } },
    msv: 2,
  },
  roots: [
    { publicKey: ROOT_KEY, kid: "Wv1XzTXIBXzZnKJbXmA2ZkY7Ok6kHPcxFRF_sYjVh2s", revocation: null, status: "active" },
  ],
};

const SAMPLES: Record<PublicContractName, Record<string, unknown>> = {
  "publicLinks.v1": LINKS,
  "catalog.v1": CATALOG,
  "branding.v1": BRANDING,
  "cloudPlans.v1": CLOUD_PLANS,
  "productPackage.v1": PRODUCT_PACKAGE,
};

const NAMES = Object.keys(PUBLIC_CONTRACTS) as PublicContractName[];

describe("the JSON Schema of each public contract is frozen by its snapshot (contratos 9 and 10)", () => {
  for (const name of NAMES) {
    test(`${name} generates exactly its committed JSON Schema`, async () => {
      const generated: unknown = publicContractJsonSchema(name);
      expect(generated).toEqual(await readSnapshot(name));
    });
  }

  test("there is one snapshot per public contract and no orphan snapshot", async () => {
    const files = (await readdir(SNAPSHOTS)).filter((file) => file.endsWith(".json")).sort();
    expect(files).toEqual(NAMES.map((name) => `${name}.json`).sort());
  });

  test("a new required field or a narrowed field no longer matches the snapshot", async () => {
    const withNewField = publicLinksV1Schema.extend({ checkoutUrl: z.url() });
    expect(z.toJSONSchema(withNewField, { io: "input" })).not.toEqual(await readSnapshot("publicLinks.v1"));
    const narrowed = catalogV1Schema.extend({ currency: z.literal("usd") });
    expect(z.toJSONSchema(narrowed, { io: "input" })).not.toEqual(await readSnapshot("catalog.v1"));
  });

  test("the published JSON Schema leaves objects open so a v1 consumer accepts new optional fields", () => {
    for (const name of NAMES) {
      expect(publicContractJsonSchema(name)).not.toHaveProperty("additionalProperties");
    }
  });
});

describe("public contract payloads", () => {
  for (const name of NAMES) {
    test(`a ${name} payload parses and drops unknown fields`, () => {
      const parsed = PUBLIC_CONTRACTS[name].safeParse({ ...SAMPLES[name], addedInV1_1: true });
      expect(parsed.success).toBe(true);
      expect(parsed.data).not.toHaveProperty("addedInV1_1");
    });
  }

  for (const name of NAMES.filter((contract) => "schema" in SAMPLES[contract])) {
    test(`a ${name} payload with another schema name is rejected`, () => {
      expect(PUBLIC_CONTRACTS[name].safeParse({ ...SAMPLES[name], schema: "other.v2" }).success).toBe(false);
    });
  }

  test("links are null when their switch is off and never a non http url", () => {
    expect(publicLinksV1Schema.safeParse({ ...LINKS, storeUrl: null, buyUrl: null }).success).toBe(true);
    expect(publicLinksV1Schema.safeParse({ ...LINKS, storeUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(publicLinksV1Schema.safeParse({ ...LINKS, upgradeUrls: { "Bad Key": "https://a.com" } }).success).toBe(
      false,
    );
  });

  test("a catalog plan prices only known intervals and the perpetual price is optional", () => {
    const plan = CATALOG.plans[0];
    expect(catalogV1Schema.safeParse({ ...CATALOG, plans: [{ ...plan, prices: { P2W: 100 } }] }).success).toBe(false);
    expect(
      catalogV1Schema.safeParse({ ...CATALOG, intervals: [{ key: "P1M", months: 1, discountPercent: 101 }] }).success,
    ).toBe(false);
    expect(catalogV1Schema.safeParse({ ...CATALOG, currency: "USD" }).success).toBe(false);
    expect(catalogV1Schema.safeParse({ ...CATALOG, plans: [{ ...plan, oncePrice: undefined }] }).success).toBe(true);
  });

  test("a new language needs no new version: labels and locales are open BCP 47 tags", () => {
    expect(brandingV1Schema.safeParse({ ...BRANDING, locale: "fr-CA" }).success).toBe(true);
    expect(brandingV1Schema.safeParse({ ...BRANDING, locale: "not a tag" }).success).toBe(false);
    const features = [{ code: "sso", labels: { de: "Einmalanmeldung", "zh-Hant": "單一登入" }, sellable: true }];
    const catalog = { ...PRODUCT_PACKAGE.catalog, features };
    expect(productPackageV1Schema.safeParse({ ...PRODUCT_PACKAGE, catalog }).success).toBe(true);
  });

  test("branding carries every sdk text and hex colors", () => {
    const { "sdk.grace": _grace, ...texts } = BRANDING.texts;
    expect(brandingV1Schema.safeParse({ ...BRANDING, texts }).success).toBe(false);
    const dark = { ...PALETTE, primary: "blue" };
    expect(brandingV1Schema.safeParse({ ...BRANDING, colors: { light: PALETTE, dark } }).success).toBe(false);
  });

  test("cloud plans use the support levels and slas of spec 05", () => {
    const plan = CLOUD_PLANS.data[0];
    expect(cloudPlansV1Schema.safeParse({ ...CLOUD_PLANS, data: [{ ...plan, sla: "99_99" }] }).success).toBe(false);
    expect(cloudPlansV1Schema.safeParse({ ...CLOUD_PLANS, data: [{ ...plan, supportLevel: "phone" }] }).success).toBe(
      false,
    );
  });

  test("a product package carries public roots of one product and never a private key", () => {
    const root = PRODUCT_PACKAGE.roots[0];
    const withRoot = (publicKey: string) => ({ ...PRODUCT_PACKAGE, roots: [{ ...root, publicKey }] });
    expect(productPackageV1Schema.safeParse(withRoot("mk_root_live_secret")).success).toBe(false);
    expect(productPackageV1Schema.safeParse(withRoot(`mk_pub_dev_${ROOT_KEY.slice(12)}`)).success).toBe(false);
    expect(productPackageV1Schema.safeParse(withRoot(`mk_pub_live_${"a".repeat(43)}`)).success).toBe(false);
    expect(productPackageV1Schema.safeParse(withRoot(`${ROOT_KEY.slice(0, -1)}B`)).success).toBe(false);
    expect(productPackageV1Schema.safeParse(withRoot(`${ROOT_KEY}A`)).success).toBe(false);
    expect(productPackageV1Schema.safeParse({ ...PRODUCT_PACKAGE, roots: [] }).success).toBe(false);
    const roots = Array.from({ length: 9 }, () => root);
    expect(productPackageV1Schema.safeParse({ ...PRODUCT_PACKAGE, roots }).success).toBe(false);
    expect(productPackageV1Schema.safeParse({ ...PRODUCT_PACKAGE, mode: "e_staging" }).success).toBe(false);
    expect(productPackageV1Schema.safeParse({ ...PRODUCT_PACKAGE, v: 2 }).success).toBe(false);
    const parsed = productPackageV1Schema.parse({ ...PRODUCT_PACKAGE, privateKey: "secret" });
    expect(parsed).not.toHaveProperty("privateKey");
  });
});

describe("store and portal URLs follow the stable contract of 03 4.8", () => {
  test("store urls for live", () => {
    const store = storeUrls("https://store.acme.com/", "acme-server");
    expect(store.plans).toBe("https://store.acme.com/acme-server");
    expect(store.buy()).toBe("https://store.acme.com/acme-server/buy");
    expect(store.buy({ instance: "jkt1", plan: "business", feature: "sso" })).toBe(
      "https://store.acme.com/acme-server/buy?instance=jkt1&plan=business&feature=sso",
    );
    expect(store.trial("trq_3q2-7wEVR0xQK6mU2b5f9A")).toBe(
      "https://store.acme.com/acme-server/trial#id=trq_3q2-7wEVR0xQK6mU2b5f9A",
    );
    expect(store.paymentLink("mk_pay_abc")).toBe("https://store.acme.com/pay/mk_pay_abc");
  });

  test("test mode adds the /test prefix right after the host, also on the default vendor path", () => {
    const store = storeUrls("https://mk.example.com/s/acme", "acme-server", "test");
    expect(store.plans).toBe("https://mk.example.com/test/s/acme/acme-server");
    const portal = portalUrls("https://portal.acme.com", "acme-server", "test");
    expect(portal.activationCode("ABCD-EFGH")).toBe("https://portal.acme.com/test/a/ABCD-EFGH");
  });

  test("portal urls for a license, an activation code and an offline request", () => {
    const portal = portalUrls("https://portal.acme.com", "acme-server");
    expect(portal.license(`lic_${ULID}`)).toBe(`https://portal.acme.com/acme-server/licenses/lic_${ULID}`);
    expect(portal.activationCode("ABCD-EFGH")).toBe("https://portal.acme.com/a/ABCD-EFGH");
    expect(portal.offline()).toBe("https://portal.acme.com/acme-server/offline");
  });
});
