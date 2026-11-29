import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LiveOrTest, liveOrTestSchema } from "@marquekey/contracts/primitives";
import { makeBrand, makeBrandAsset, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEmailSender } from "@marquekey/db/testing/email-templates.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makePlanStoreTerms, makePrice, makeStorePlan } from "@marquekey/db/testing/store-pricing.factory";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";
import { makeStoreCustomer, makeStoreSession } from "@marquekey/db/testing/store-users.factory";
import { makeTrial } from "@marquekey/db/testing/trials.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { EMAIL_DEFAULTS, EMAIL_KEYS } from "@marquekey/i18n/emails";
import { hashSecret } from "@marquekey/platform/secrets";
import { createApp } from "../app.ts";
import { enqueueTemplatedEmail } from "../emails/emails.queue.ts";
import { SAMPLE_VALUES } from "../emails/emails.render.ts";
import { sendQueuedEmails } from "../emails/emails.send.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { sessionCookieName, storeSessionCookie } from "../store-accounts/store-accounts.session.ts";
import { sendTrialNotices } from "../trials/trials.notices.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { CLIENT_IP_HEADER } from "./client-ip.ts";
import type { App } from "./context.ts";
import { STORE_MODE_HEADER, TEST_PATH } from "./host-routing.ts";
import { createOutboundHttp, outboundLimits, publicOutboundNetwork } from "./outbound-http.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import type { FakeMail } from "./testing/mail.fake.ts";
import {
  BUILD_TIMEOUT,
  type Built,
  buildHostApps,
  filesOf,
  headerFindings,
  mailFindings,
  rawMessage,
  shownBody,
  textFindings,
} from "./testing/whitelabel.ts";
import { useHarness } from "./testing.ts";

const BRAND_NAME = /marquekey/i;
const STORE_HOST = "shop.northwind.test";
const CLIENT_IP = "198.51.100.7";
const PUBLIC_SMTP = "93.184.216.34";
const SMTP_HOSTS: Record<string, string[]> = {
  "smtp.northwind.test": [PUBLIC_SMTP],
};
const MODES: readonly LiveOrTest[] = ["live", "test"];
const STORE_PAGES = ["/", "/sign-in", "/complete-account", "/licenses", "/pay/canceled", "/pay/unknown-token"];
const PRODUCT_PAGES = ["", "/buy", "/trial", "/contact", "/orders/ord_00000000000000000000000000"];
const PORTAL_PAGES = ["/portal", "/portal/sign-in", "/portal/invoices", "/portal/a/ABCD-EFGH"];
const LIVE_TRIAL_NOTICES = 2;
const VERIFIED_AT = new Date("2025-12-01T00:00:00Z");
const SESSION_ENDS_AT = new Date("2027-01-01T00:00:00Z");
const TRIAL_ENDING_AT = new Date("2026-01-03T00:00:00Z");
const TRIAL_ENDED_AT = new Date("2025-12-20T00:00:00Z");

const random = seededRandom("whitelabel");
const vendorId = fixtureId(random, "ven_");
const productId = fixtureId(random, "prod_");
const plainVendorId = fixtureId(random, "ven_");
const harness = useHarness("whitelabel");
const mail = () => harness.deps.mail as FakeMail;

interface Fixture {
  slug: string;
  licenses: Record<LiveOrTest, string>;
}

const contextOf = (mode: LiveOrTest, tenantVendor = vendorId): FixtureContext =>
  createFixtureContext(harness.sql, {
    seed: `whitelabel:${tenantVendor}:${mode}`,
    tenant: { vendorId: tenantVendor, productId, mode, resellerId: null },
  });

const tokenOf = (mode: LiveOrTest) => `northwind${mode}session`;

async function seedMode(ctx: FixtureContext): Promise<string> {
  const mode = liveOrTestSchema.parse(ctx.tenant.mode);
  await makeStoreSettings(ctx, {
    storeEnabled: true,
    checkoutEnabled: true,
    trialsEnabled: true,
    portalEnabled: true,
    contactSalesEnabled: true,
    paymentLinksEnabled: true,
  });
  const plan = await makePlan(ctx, { name: "Northwind Team" });
  await makePrice(ctx, { plan });
  await makeStorePlan(ctx, { plan, isPublished: true, defaultInterval: "P1M", nameLabels: { en: "Team" } });
  await makePlanStoreTerms(ctx, { plan });
  const customer = await makeCustomer(ctx, { name: "Contoso" });
  const contact = await makeContact(ctx, { customer, email: `buyer-${mode}@contoso.test`, portalRole: "manager" });
  const license = await makeLicense(ctx, { plan, customer });
  const storeCustomer = await makeStoreCustomer(ctx, { email: contact.email });
  await makeStoreSession(ctx, { storeCustomer, tokenHash: hashSecret(tokenOf(mode)), expiresAt: SESSION_ENDS_AT });
  for (const [index, endsAt] of [TRIAL_ENDING_AT, TRIAL_ENDED_AT].entries()) {
    const trialCustomer = await makeCustomer(ctx, { name: `Fabrikam ${index}` });
    await makeContact(ctx, { customer: trialCustomer, email: `trial-${index}-${mode}@fabrikam.test` });
    const trialLicense = await makeLicense(ctx, {
      plan,
      customer: trialCustomer,
      term: "trial",
      contractEndsAt: endsAt,
    });
    const trialBuyer = await makeStoreCustomer(ctx, { email: `trial-${index}-${mode}@fabrikam.test` });
    await makeTrial(ctx, { license: trialLicense, customer: trialCustomer, storeCustomer: trialBuyer, endsAt });
  }
  return license.id;
}

async function seedVendor(): Promise<Fixture> {
  const live = contextOf("live");
  const slug = "northwind-server";
  await makeVendor(live, { name: "Northwind Tools", slug: "northwind" });
  await makeProduct(live, { name: "Northwind Server", slug });
  const brand = await makeBrand(live, {
    name: "Northwind",
    legalName: "Northwind Tools Ltd",
    supportEmail: "help@northwind.test",
    supportUrl: "https://help.northwind.test",
    termsUrl: "https://northwind.test/terms",
    privacyUrl: "https://northwind.test/privacy",
  });
  await makeBrandAsset(live, { brand });
  await makeBrandAsset(live, { brand, kind: "favicon" });
  await makeBrandDomain(live, {
    brand,
    host: STORE_HOST,
    purpose: "store",
    status: "verified",
    verifiedAt: VERIFIED_AT,
  });
  await makeEmailSender(live, {
    fromAddress: "billing@northwind.test",
    fromName: "Northwind Billing",
    host: "smtp.northwind.test",
    port: 587,
    security: "starttls",
  });
  return {
    slug,
    licenses: { live: await seedMode(live), test: await seedMode(contextOf("test")) },
  };
}

interface Visit {
  app: App;
  mode: LiveOrTest;
  signedIn: boolean;
}

interface Answer {
  status: number;
  text: string;
  findings: string[];
}

async function visit({ app, mode, signedIn }: Visit, method: string, path: string, body?: unknown): Promise<Answer> {
  const cookie = storeSessionCookie(harness.deps, { vendorId, mode }, tokenOf(mode));
  const response = await app.request(`http://${STORE_HOST}${path}`, {
    method,
    headers: {
      [CLIENT_IP_HEADER]: CLIENT_IP,
      origin: `http://${STORE_HOST}`,
      ...(mode === "test" ? { [STORE_MODE_HEADER]: mode } : {}),
      ...(signedIn ? { cookie: `${sessionCookieName(mode)}=${cookie}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const where = `${method} ${path} (${mode})`;
  return {
    status: response.status,
    text,
    findings: [
      ...headerFindings(BRAND_NAME, where, response.headers),
      ...textFindings(BRAND_NAME, where, shownBody(response.headers.get("content-type") ?? "", text)),
      ...(response.status >= 500 ? [`${where} failed with ${response.status}`] : []),
    ],
  };
}

const prefixOf = (mode: LiveOrTest) => (mode === "test" ? TEST_PATH : "");

function pagesOf(slug: string, licenseId: string): string[] {
  return [
    ...STORE_PAGES,
    ...PRODUCT_PAGES.map((page) => `/${slug}${page}`),
    ...PORTAL_PAGES,
    `/portal/${slug}`,
    `/portal/${slug}/offline`,
    `/portal/${slug}/licenses/${licenseId}`,
    `/portal/${slug}/licenses/${licenseId}/change`,
  ];
}

const ASSET_REFERENCE = /(?:src|href)="(\/[^"]+)"/g;

async function siteFindings(site: Visit, built: Built, fixture: Fixture): Promise<string[]> {
  const prefix = prefixOf(site.mode);
  const findings: string[] = [];
  const expectOk = async (method: string, path: string, body?: unknown) => {
    const answer = await visit(site, method, path, body);
    findings.push(
      ...answer.findings,
      ...(answer.status === 200 ? [] : [`${method} ${path} (${site.mode}) answered ${answer.status} ${answer.text}`]),
    );
    return answer;
  };
  const referenced = new Set<string>();
  for (const page of pagesOf(fixture.slug, fixture.licenses[site.mode])) {
    const answer = await expectOk("GET", `${prefix}${page}`);
    for (const [, reference = ""] of answer.text.matchAll(ASSET_REFERENCE)) {
      referenced.add(reference);
    }
  }
  const served = [
    ...built.files.store.map((file) => `/store/${file}`),
    ...built.files.portal.map((file) => `/portal/${file}`),
  ];
  for (const path of new Set([...referenced, ...served])) {
    await expectOk("GET", path);
  }
  for (const path of served.filter((file) => file.endsWith(".js") || file.endsWith(".css"))) {
    const map = await visit(site, "GET", `${path}.map`);
    findings.push(...(map.status === 200 ? [`GET ${path}.map (${site.mode}) serves a source map`] : []));
  }
  return findings;
}

async function apiFindings(site: Visit, fixture: Fixture): Promise<string[]> {
  const { slug } = fixture;
  const license = fixture.licenses[site.mode];
  const findings: string[] = [];
  const ok = [
    "/v1/public/brand",
    `/v1/public/links?product=${slug}`,
    `/v1/public/products/${slug}/branding`,
    `/v1/public/products/${slug}/catalog`,
    "/v1/store/products",
    `/v1/store/${slug}/catalog`,
    "/v1/store/auth/options",
    "/v1/store/me",
    "/v1/portal/licenses",
    `/v1/portal/licenses/${license}`,
    `/v1/portal/licenses/${license}/activations`,
    "/brand/theme.css",
    "/brand/assets/logo-light",
  ];
  for (const path of ok) {
    const answer = await visit(site, "GET", path);
    findings.push(
      ...answer.findings,
      ...(answer.status === 200 ? [] : [`GET ${path} (${site.mode}) answered ${answer.status} ${answer.text}`]),
    );
  }
  const refused: [string, string, unknown?][] = [
    ["GET", `/v1/public/products/${slug}/trial`],
    ["GET", "/v1/store/orders/ord_00000000000000000000000000"],
    ["GET", "/v1/store/pay/unknown-token"],
    ["GET", "/v1/store/unknown-route"],
    ["GET", "/v1/portal/activation-links/ABCD-EFGH"],
    ["GET", "/v1/portal/invoices"],
    ["POST", "/v1/store/auth/magic-link/verify", { token: "unknown" }],
    ["POST", `/v1/store/unknown-product/quote`, {}],
  ];
  for (const [method, path, body] of refused) {
    findings.push(...(await visit(site, method, path, body)).findings);
  }
  const anonymous = await visit({ ...site, signedIn: false }, "GET", "/v1/portal/licenses");
  findings.push(...anonymous.findings);
  return findings;
}

async function flowFindings(site: Visit, fixture: Fixture): Promise<{ sent: number; findings: string[] }> {
  const steps: [string, string, unknown?][] = [
    ["POST", "/v1/store/auth/magic-link", { email: `buyer-${site.mode}@contoso.test` }],
    ["POST", `/v1/portal/licenses/${fixture.licenses[site.mode]}/send-key`],
    [
      "POST",
      `/v1/public/products/${fixture.slug}/sales-contacts`,
      { name: "Sam Prospect", email: "sam@prospect.test", message: "A quote for 20 seats" },
    ],
  ];
  const findings: string[] = [];
  for (const [method, path, body] of steps) {
    const answer = await visit(site, method, path, body);
    findings.push(
      ...answer.findings,
      ...(answer.status < 300 ? [] : [`${method} ${path} (${site.mode}) answered ${answer.status} ${answer.text}`]),
    );
  }
  return { sent: steps.length, findings };
}

async function deliveredFindings(): Promise<{ count: number; findings: string[] }> {
  mail().sent.length = 0;
  while ((await sendQueuedEmails(harness.deps)) > 0) {}
  const findings: string[] = [];
  for (const { mail: sent } of mail().sent) {
    findings.push(...mailFindings(BRAND_NAME, sent, await rawMessage(sent)));
  }
  return { count: mail().sent.length, findings };
}

async function queueEveryTemplate(tenantVendor: string): Promise<number> {
  let count = 0;
  await harness.db.transaction(async (tx) => {
    for (const locale of Object.keys(EMAIL_DEFAULTS)) {
      for (const key of EMAIL_KEYS) {
        await enqueueTemplatedEmail(tx, harness.deps, {
          key,
          to: `reader-${count}@contoso.test`,
          locale,
          vendor: { id: tenantVendor, mode: "live" },
          productId,
          origin: `http://${STORE_HOST}`,
          values: SAMPLE_VALUES,
        });
        count += 1;
      }
    }
  });
  return count;
}

async function useInstanceSmtp(from: string) {
  await harness.db.transaction((tx) =>
    writeInstanceSecret(
      tx,
      harness.deps,
      "smtp",
      JSON.stringify({
        host: "smtp.instance.test",
        port: 587,
        security: "starttls",
        username: null,
        password: null,
        from,
      }),
      harness.deps.now(),
    ),
  );
}

let fixture: Fixture;
let built: Built;

beforeAll(async () => {
  harness.deps.outbound = createOutboundHttp({
    ...publicOutboundNetwork({
      blockedAddresses: () => [],
      plainHttpAllowlist: [],
      limits: () => outboundLimits(harness.db),
    }),
    resolve: async (hostname) => SMTP_HOSTS[hostname] ?? [],
  });
  built = await buildHostApps();
  fixture = await seedVendor();
}, BUILD_TIMEOUT);

afterAll(async () => {
  await Promise.all(Object.values(built?.roots ?? {}).map((root) => rm(root, { recursive: true, force: true })));
});

describe("a store and a portal under the vendor's brand never say Marquekey", () => {
  test(
    "the pages, their assets and the API answers on the vendor's host, in live and in test",
    async () => {
      const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
      const findings: string[] = [];
      for (const mode of MODES) {
        const site = { app, mode, signedIn: true };
        findings.push(...(await siteFindings(site, built, fixture)), ...(await apiFindings(site, fixture)));
      }
      expect(findings).toEqual([]);
    },
    BUILD_TIMEOUT,
  );

  test(
    "every email, rendered in every language and sent from the store, the portal and the trial notices",
    async () => {
      await useInstanceSmtp("Marquekey <noreply@marquekey.example>");
      const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, built.roots);
      const flows = await flowFindings({ app, mode: "live", signedIn: true }, fixture);
      const notices = await sendTrialNotices(harness.deps);
      const templates = await queueEveryTemplate(vendorId);
      const { count, findings } = await deliveredFindings();
      expect(notices).toBeGreaterThan(0);
      expect(count).toBeGreaterThanOrEqual(templates + LIVE_TRIAL_NOTICES + flows.sent);
      expect([...flows.findings, ...findings]).toEqual([]);
    },
    BUILD_TIMEOUT,
  );
});

describe("the check fails when the brand leaks", () => {
  test("a vendor without its own SMTP on an instance whose sender says Marquekey shows it in From and Message-ID", async () => {
    const ctx = contextOf("live", plainVendorId);
    await makeVendor(ctx, { name: "Plain Vendor" });
    await makeBrand(ctx, { name: "Plain" });
    await useInstanceSmtp("Marquekey <noreply@marquekey.example>");
    await queueEveryTemplate(plainVendorId);
    const { findings } = await deliveredFindings();
    expect(findings.some((finding) => finding.includes(" from: "))).toBe(true);
    expect(findings.some((finding) => finding.includes(" message id: "))).toBe(true);
    expect(findings.some((finding) => finding.includes(" headers: "))).toBe(true);
  });

  test(
    "an asset that names the brand in another case and a public source map are reported",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "whitelabel-leak-"));
      try {
        await writeFile(
          join(root, "index.html"),
          '<!doctype html><script src="/store/assets/app-0a1b2c3d.js"></script>',
        );
        await mkdir(join(root, "assets"));
        await writeFile(join(root, "assets", "app-0a1b2c3d.js"), 'console.log("Powered by MarqueKey")');
        await writeFile(join(root, "assets", "app-0a1b2c3d.js.map"), "{}");
        const leaking = { roots: { ...built.roots, store: root }, files: { store: await filesOf(root), portal: [] } };
        const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX, leaking.roots);
        const findings = await siteFindings({ app, mode: "live", signedIn: true }, leaking, fixture);
        expect(findings.some((finding) => finding.startsWith("GET /store/assets/app-0a1b2c3d.js (live): "))).toBe(true);
        expect(findings).toContain("GET /store/assets/app-0a1b2c3d.js.map (live) serves a source map");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    BUILD_TIMEOUT,
  );
});
