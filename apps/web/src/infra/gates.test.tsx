import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import type { ProductGrant } from "./session.ts";
import { infinite, RULES, render, seedMe, seedVendorMe } from "./testing.tsx";

const { ruleAllows, subjectOf } = await import("./can.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");
const { RESELLER_NAV_PATHS } = await import("./nav.ts");
const { modeStore } = await import("./mode.ts");

function capabilities(isLocked: boolean, capability = "resellers.issuers") {
  return (client: QueryClient) =>
    client.setQueryData(capabilitiesQuery.queryKey, {
      state: "valid",
      upgradeUrl: "https://example.test/upgrade",
      items: [
        {
          capability,
          status: isLocked ? "locked" : "enabled",
          tier: "enterprise",
          scope: "vendor",
          limitKey: null,
          limit: null,
        },
      ],
    } as never);
}

const reseller = (client: QueryClient) => seedVendorMe(client, { role: "admin", resellerId: "res_1", grants: [] });

test("a reseller write marked licensed needs resellers.issuers, reads and revokes do not", () => {
  const rule = (id: string) => RULES.find((row) => row.operationId === id);
  const member = subjectOf({ role: "admin", resellerId: "res_1" });
  const vendor = subjectOf({ role: "admin", resellerId: null });
  assert.equal(ruleAllows(rule("customers.create"), member, "test", true, null, false), false);
  assert.equal(ruleAllows(rule("customers.create"), member, "test", true, null, true), true);
  assert.equal(ruleAllows(rule("customers.create"), vendor, "test", true, null, false), true);
  assert.equal(ruleAllows(rule("apiKeys.revoke"), member, "test", true, null, false), true);
  assert.equal(ruleAllows(rule("stripeConnections.list"), member, "test", true, null, false), true);
});

test("without resellers.issuers a reseller member gets no API key or webhook writes", async () => {
  const { Page: KeysPage } = await import("../api-keys/api-keys.page.tsx");
  const { Page: HooksPage } = await import("../webhooks/webhooks.page.tsx");
  const { apiKeysQuery } = await import("../api-keys/api-keys.queries.ts");
  const { webhooksQuery } = await import("../webhooks/webhooks.queries.ts");
  const seed = (isLocked: boolean) => (client: QueryClient) => {
    reseller(client);
    capabilities(isLocked)(client);
    client.setQueryData(apiKeysQuery("test").queryKey, infinite([]));
    client.setQueryData(webhooksQuery("test").queryKey, infinite([]));
  };
  assert.doesNotMatch(render(KeysPage, { seed: seed(true) }), /Create key/);
  assert.match(render(KeysPage, { seed: seed(false) }), /Create key/);
  assert.doesNotMatch(render(HooksPage, { seed: seed(true) }), /New webhook/);
  assert.match(render(HooksPage, { seed: seed(false) }), /New webhook/);
});

test("without resellers.issuers a reseller member gets no customer, plan or brand writes", async () => {
  const { Page: CustomersPage } = await import("../customers/customers.page.tsx");
  const { Page: BrandPage } = await import("../brand/brand.page.tsx");
  const { customersQuery } = await import("../customers/customers.queries.ts");
  const html = (isLocked: boolean) =>
    render(CustomersPage, {
      seed: (client) => {
        reseller(client);
        capabilities(isLocked)(client);
        client.setQueryData(customersQuery("", false).queryKey, infinite([]));
      },
    });
  assert.doesNotMatch(html(true), /New customer/);
  assert.match(html(false), /New customer/);
  const { brandQuery } = await import("../brand/brand.queries.ts");
  const brand = (isLocked: boolean) =>
    render(BrandPage, {
      seed: (client) => {
        reseller(client);
        capabilities(isLocked)(client);
        client.setQueryData(brandQuery.queryKey, null as never);
      },
    });
  assert.match(brand(true), /<fieldset disabled=""/);
  assert.doesNotMatch(brand(false), /<fieldset disabled=""/);
});

const SALES_A: ProductGrant = {
  productId: "prod_a",
  levels: { "licenses:manage": "full", "licenses:operate": "full" },
};

const LICENSE = {
  id: "lic_1",
  customerId: "cus_1",
  resellerId: null,
  planId: "plan_1",
  status: "active",
  suspensionReason: null,
  term: "perpetual",
  contractEndsAt: null,
  paidThroughAt: null,
  scheduledMaxActivations: null,
  revision: 1,
  overLimit: null,
  deletable: true,
  deleteBlockedBy: [],
} as const;

test("with all products selected a license of another product gets no actions from a grant elsewhere", async () => {
  const { LicenseActions } = await import("../licenses/licenses.actions.tsx");
  const html = (productId: string, grants: ProductGrant[], role: "viewer" | "admin" = "viewer") =>
    render(() => <LicenseActions license={{ ...LICENSE, productId } as never} />, {
      seed: (client) => seedVendorMe(client, { role, grants }),
    });
  assert.match(html("prod_a", [SALES_A]), /Suspend/);
  assert.doesNotMatch(html("prod_b", [SALES_A]), /Suspend/);
  assert.doesNotMatch(html("prod_b", [SALES_A]), /Delete/);
  const reader: ProductGrant = { productId: "prod_a", levels: { "licenses:manage": "read" } };
  assert.doesNotMatch(html("prod_a", [reader], "admin"), /Suspend/);
});

test("floating leases are cut only on licenses of a product the grant reaches", async () => {
  const { LicenseLeases: Leases } = await import("../enterprise/floating/floating.leases.tsx");
  const { leasesQuery } = await import("../enterprise/floating/floating.queries.ts");
  const lease = {
    id: "ls_1",
    licenseId: "lic_1",
    activationId: "act_1",
    hostname: "host-a",
    kind: "lease",
    status: "live",
    expiresAt: "2026-10-01T11:00:00Z",
    releasedAt: null,
    instanceJkt: "jkt",
    grantedAt: "2026-10-01T10:00:00Z",
  };
  const html = (productId: string) =>
    render(() => <Leases licenseId="lic_1" productId={productId} resellerId={null} size={3} />, {
      seed: (client) => {
        seedVendorMe(client, { role: "viewer", grants: [SALES_A] });
        client.setQueryData(leasesQuery("lic_1").queryKey, infinite([lease]) as never);
      },
    });
  assert.match(html("prod_a"), /Cut lease/);
  assert.doesNotMatch(html("prod_b"), /Cut lease/);
});

test("environments are managed only in the product the grant reaches", async () => {
  const { Page } = await import("../enterprise/environments/environments.page.tsx");
  const { environmentsQuery } = await import("../enterprise/environments/environments.queries.ts");
  const { productsQuery } = await import("./product.queries.ts");
  const grant: ProductGrant = { productId: "prod_a", levels: { "products:manage": "full" } };
  const html = (first: string) =>
    render(Page, {
      seed: (client) => {
        seedVendorMe(client, { role: "viewer", grants: [grant] });
        capabilities(false, "products.environments")(client);
        const products = [
          { id: "prod_a", name: "A" },
          { id: "prod_b", name: "B" },
        ];
        client.setQueryData(
          productsQuery("ven_1").queryKey,
          products.sort((x) => (x.id === first ? -1 : 1)),
        );
        client.setQueryData(environmentsQuery("ven_1").queryKey, [] as never);
      },
    });
  assert.match(html("prod_a"), /New environment/);
  assert.doesNotMatch(html("prod_b"), /New environment/);
});

test("the distribution history offers Restore only to who can restore", async () => {
  const { HistoryDialog } = await import("../enterprise/distribution/distribution.dialogs.tsx");
  const { versionsQuery } = await import("../enterprise/distribution/distribution.queries.ts");
  const brand = { id: "brd_1", productId: "prod_a", name: "Main", currentVersion: 2 } as never;
  const html = (canRestore: boolean) =>
    render(() => <HistoryDialog brand={brand} canRestore={canRestore} onClose={() => {}} />, {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(versionsQuery("brd_1").queryKey, {
          data: [
            { version: 2, isSigned: false, exp: null, createdAt: "2026-10-02T00:00:00Z" },
            { version: 1, isSigned: false, exp: null, createdAt: "2026-10-01T00:00:00Z" },
          ],
        } as never);
      },
    });
  assert.match(html(true), /Restore version 1/);
  assert.doesNotMatch(html(false), /Restore version/);
});

test("a reseller on a test panel cannot approve a live CLI login and is told what to do", async () => {
  const { Review } = await import("../auth/auth.cli-login.page.tsx");
  const login = {
    id: "cli_1",
    clientName: "marquekey",
    clientVersion: "1.0.0",
    hostname: "laptop",
    os: "darwin",
    arch: "arm64",
    approximateIp: null,
    isOtherIp: false,
    requestedMode: "live",
    requestedAt: "2026-10-01T00:00:00Z",
    expiresAt: "2026-10-01T00:10:00Z",
  } as const;
  const html = (requestedMode: "test" | "live", isReseller: boolean) =>
    render(() => <Review code="BCDF-GHJK" login={{ ...login, requestedMode }} onDone={() => {}} />, {
      seed: (client) => seedVendorMe(client, { role: "admin", resellerId: isReseller ? "res_1" : null, grants: [] }),
    });
  modeStore.set("test");
  const blocked = html("live", true);
  assert.doesNotMatch(blocked, />Approve</);
  assert.match(blocked, /live mode and open this page again/);
  assert.match(blocked, /marquekey login/);
  assert.match(html("test", true), />Approve</);
  assert.match(html("live", false), />Approve</);
  modeStore.set("live");
  assert.match(html("live", true), />Approve</);
  modeStore.set("test");
});

test("Releases without the distribution capability offers no writes and says so", async () => {
  const { Page, nav } = await import("../artifacts/artifacts.page.tsx");
  const { artifactsQuery } = await import("../artifacts/artifacts.queries.ts");
  const { productsQuery } = await import("./product.queries.ts");
  const html = (isLocked: boolean) =>
    render(Page, {
      seed: (client) => {
        seedMe(client);
        capabilities(isLocked, "distribution.artifacts")(client);
        client.setQueryData(artifactsQuery("test", null).queryKey, infinite([]));
        client.setQueryData(productsQuery("ven_1").queryKey, []);
      },
    });
  assert.doesNotMatch(html(true), /New release/);
  assert.match(html(true), /Releases/);
  assert.match(html(false), /New release/);
  assert.equal(nav.capability, "distribution.artifacts");
});

test("the reseller menu has orders, subscriptions, emails and texts", () => {
  for (const path of ["/sales/orders", "/sales/subscriptions", "/emails", "/texts"]) {
    assert.ok(RESELLER_NAV_PATHS.includes(path), path);
  }
});

test("a reseller sees texts and email templates without save, reset or send-test", async () => {
  const { Page } = await import("../texts/texts.page.tsx");
  const { textsQuery } = await import("../texts/texts.queries.ts");
  const html = render(Page, {
    seed: (client) => {
      reseller(client);
      client.setQueryData(textsQuery(null).queryKey, {
        maxCharacters: 500,
        keys: [{ textKey: "store.headline", overrides: [{ locale: "en", value: "Hi", updatedAt: "2026-10-30" }] }],
      } as never);
    },
  });
  assert.match(html, />Hi</);
  assert.doesNotMatch(html, /Use the default/);
  assert.doesNotMatch(html, />Save</);
});

test("the instances tab of a reseller lists them from the activations, with no usage call", async () => {
  const { LicenseInstances } = await import("../activations/activations.instances.tsx");
  const { activationsQuery } = await import("../licenses/licenses.queries.ts");
  const { eventsQuery, NO_EVENT_FILTERS } = await import("../events/events.queries.ts");
  const html = render(
    () => <LicenseInstances licenseId="lic_1" planId="plan_1" productId="prod_a" resellerId={null} />,
    {
      seed: (client) => {
        reseller(client);
        client.setQueryData(
          activationsQuery("lic_1").queryKey,
          infinite([{ id: "act_7", status: "active", isOffline: false, lastSeenAt: "2026-10-02T00:00:00Z" }]),
        );
        client.setQueryData(
          eventsQuery({ ...NO_EVENT_FILTERS, licenseId: "lic_1", action: "activation.*" }).queryKey,
          infinite([]),
        );
      },
    },
  );
  assert.match(html, /act_7/);
  assert.match(html, /Deactivate/);
  assert.doesNotMatch(html, /403|forbidden/i);
});

test("the vendor reads the instances of a reseller license with no write button, the reseller still has them", async () => {
  const { LicenseInstances } = await import("../activations/activations.instances.tsx");
  const { activationsQuery, usageQuery } = await import("../licenses/licenses.queries.ts");
  const { eventsQuery, NO_EVENT_FILTERS } = await import("../events/events.queries.ts");
  const html = (seedViewer: (client: QueryClient) => void) =>
    render(() => <LicenseInstances licenseId="lic_1" planId="plan_1" productId="prod_a" resellerId="res_1" />, {
      seed: (client) => {
        seedViewer(client);
        client.setQueryData(usageQuery("lic_1").queryKey, {
          activations: [
            {
              activationId: "act_7",
              status: "active",
              reportedAt: "2026-10-02T00:00:00Z",
              source: "online",
              usage: {},
            },
          ],
        } as never);
        client.setQueryData(
          activationsQuery("lic_1").queryKey,
          infinite([{ id: "act_7", status: "active", isOffline: false, lastSeenAt: "2026-10-02T00:00:00Z" }]),
        );
        client.setQueryData(
          eventsQuery({ ...NO_EVENT_FILTERS, licenseId: "lic_1", action: "activation.*" }).queryKey,
          infinite([]),
        );
      },
    });
  const vendor = html((client) => seedVendorMe(client, { role: "admin", resellerId: null, grants: [] }));
  assert.match(vendor, /act_7/);
  assert.doesNotMatch(vendor, /Deactivate/);
  assert.match(html(reseller), /Deactivate/);
});

test("the old root cannot be retired until a root is leaving", async () => {
  const { Page } = await import("../enterprise/trust/rotation.page.tsx");
  const { rootsQuery, adoptionQuery } = await import("../enterprise/trust/rotation.queries.ts");
  const { productsQuery } = await import("./product.queries.ts");
  const root = (id: string, isCurrent: boolean, createdAt: string, minVersion: string | null) => ({
    id,
    publicKey: `mk_pub_${id}`,
    status: "active",
    custody: "server",
    minVersion,
    isCurrent,
    promotedAt: minVersion ? "2026-03-01T00:00:00Z" : null,
    certificatesUntil: null,
    createdAt,
  });
  const html = (roots: ReturnType<typeof root>[]) =>
    render(Page, {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme", slug: "acme" }] as never);
        client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
        client.setQueryData(rootsQuery("prod_1", "test").queryKey, {
          trustMode: "simple",
          isImported: false,
          data: roots,
          publicKeys: roots.map((item) => item.publicKey),
          issuers: [],
          brandsToResign: 0,
        } as never);
        client.setQueryData(adoptionQuery("prod_1", "test").queryKey, {
          targetPercent: 95,
          windowDays: 30,
          roots: [],
        } as never);
      },
    });
  assert.doesNotMatch(html([root("a", true, "2026-01-01T00:00:00Z", null)]), /Retire old root/);
  assert.match(
    html([root("a", false, "2026-01-01T00:00:00Z", null), root("b", true, "2026-02-01T00:00:00Z", "2.0.0")]),
    /Retire old root/,
  );
});

test("opening a notification of another mode switches the panel to that mode", async () => {
  const { switchToModeOf } = await import("../notifications/notifications.queries.ts");
  modeStore.set("test");
  switchToModeOf({ mode: "live" });
  assert.equal(modeStore.get(), "live");
  switchToModeOf({ mode: null });
  assert.equal(modeStore.get(), "live");
  modeStore.set("test");
});

test("the social sign-in goes back inside the dashboard base path", async () => {
  const { startSocialSignIn } = await import("./social.ts");
  const calls: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ url: "https://example.test/o" }), {
      headers: { "content-type": "application/json" },
    });
  }) as never;
  try {
    await startSocialSignIn("github", "/licenses").catch(() => undefined);
  } finally {
    globalThis.fetch = original;
  }
  const body = calls[0] as { callbackURL: string; errorCallbackURL: string };
  assert.match(body.callbackURL, /\/licenses$/);
  assert.match(body.errorCallbackURL, /\/login$/);
  assert.doesNotMatch(body.callbackURL, /^\/dashboard\/dashboard/);
});

test("the home shows a plain zero when there is no revenue, never a dollar amount", async () => {
  const { BusinessCards } = await import("../home/home.page.tsx");
  const { revenueSummaryQuery, trialsSummaryQuery } = await import("../home/home.queries.ts");
  const html = render(() => <BusinessCards productId={null} />, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(revenueSummaryQuery(null).queryKey, {
        estimate: true,
        totals: [],
        failedPayments: 0,
        renewalsThisMonth: 0,
      });
      client.setQueryData(trialsSummaryQuery(null).queryKey, {
        totals: { active: 0, started: 0, converted: 0, conversionRate: null },
      });
    },
  });
  assert.doesNotMatch(html, /\$/);
});

test("the catalog and hosts of a product are written only with a grant on that product", async () => {
  const { CatalogTransfer } = await import("../products/products.catalog.tsx");
  const { Hosts } = await import("../products/products.keys.tsx");
  const { hostsQuery } = await import("../products/products.queries.ts");
  const grant: ProductGrant = {
    productId: "prod_a",
    levels: { "catalog:manage": "full", "product_hosts:manage": "full" },
  };
  const seed = (client: QueryClient) => {
    seedVendorMe(client, { role: "viewer", grants: [grant] });
    client.setQueryData(hostsQuery("prod_a").queryKey, { data: [] } as never);
    client.setQueryData(hostsQuery("prod_b").queryKey, { data: [] } as never);
  };
  const catalog = (productId: string) => render(() => <CatalogTransfer productId={productId} slug="x" />, { seed });
  assert.doesNotMatch(catalog("prod_b"), /Catalog file/);
  assert.match(catalog("prod_a"), /Catalog file/);
  const hosts = (productId: string) => render(() => <Hosts productId={productId} />, { seed });
  assert.doesNotMatch(hosts("prod_b"), /Add host|Add a host/);
});
