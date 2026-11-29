import { FakeServer } from "./server.ts";
import type { TestLicense } from "./signer.ts";

export const PRODUCT = "prod_01JB7P9K2A";
export const LICENSE_KEY = "mk_lic_test_correct-horse-battery-staple";
export const OTHER_LICENSE_KEY = "mk_lic_test_tr0ub4dor-and-3";
export const LICENSE_SUBS = { [LICENSE_KEY]: "lic_01JB7R1N8C", [OTHER_LICENSE_KEY]: "lic_01JB7R1N8D" } as const;
export const START = 1_792_310_400;
export const DAY = 86_400;
export const DOCUMENT_LIFE = 30 * DAY;
export const DOCUMENT_GRACE = 14 * DAY;
export const ISSUER_SUBS = ["iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M", "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N"];

const LICENSE: TestLicense = {
  plan: "plan_01JB7P9Z3D",
  customer: "cus_01JB7R0F1Q",
  features: ["sso", "audit"],
  limits: { seats: 25 },
  term: { kind: "subscription", interval: "P1M" },
  metadata: { regions: ["us", "eu"] },
};

const PALETTE = { primary: "#1d4ed8", accent: "#e0e7ff", background: "#ffffff", foreground: "#111827" };

export function brandingOf(texts: Record<string, string> = {}, name = "Acme") {
  return {
    schema: "branding.v1",
    locale: "en",
    name,
    colors: { light: PALETTE, dark: PALETTE },
    logos: { light: null, dark: null, favicon: null },
    links: {
      storeUrl: "https://store.acme.test/prod",
      portalUrl: null,
      supportUrl: "https://acme.test/help",
      salesContactUrl: null,
    },
    texts: {
      "sdk.expired": "",
      "sdk.grace": "",
      "sdk.featureNotLicensed": "",
      "sdk.instanceLimitReached": "",
      "sdk.unlicensed": "",
      ...texts,
    },
  };
}

export function linksOf(overrides: Record<string, unknown> = {}) {
  return {
    schema: "publicLinks.v1",
    storeUrl: "https://store.acme.test/prod",
    portalUrl: null,
    buyUrl: "https://store.acme.test/prod/buy",
    trialUrl: null,
    salesContactUrl: null,
    supportUrl: null,
    trialDays: null,
    upgradeUrls: {},
    ...overrides,
  };
}

export async function startFakeServer(clock: () => number): Promise<FakeServer> {
  const server = await FakeServer.start({
    product: PRODUCT,
    clock,
    licenses: Object.fromEntries(
      Object.entries(LICENSE_SUBS).map(([key, licenseId]) => [key, { ...LICENSE, licenseId }]),
    ),
  });
  await server.signer.rotateIssuer(ISSUER_SUBS[0]);
  return server;
}

export { problem } from "./server.ts";
