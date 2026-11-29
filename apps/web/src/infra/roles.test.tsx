import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { QueryClient } from "@tanstack/react-query";
import type { Role } from "./session.ts";
import { infinite, render, seedMe } from "./testing.tsx";

const { navFor, navItemsOf, permissionOf, permissionPatternsOf } = await import("./nav.ts");
const { collectPages } = await import("@marquekey/ui/page-modules.ts");

const SRC = fileURLToPath(new URL("..", import.meta.url));
const fakeModules: Record<string, unknown> = {};
for (const feature of readdirSync(SRC, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  for (const file of readdirSync(join(SRC, feature.name)).filter((name) => name.endsWith(".page.tsx"))) {
    const text = readFileSync(join(SRC, feature.name, file), "utf8");
    const route = /export const route = "([^"]+)"/.exec(text)?.[1];
    if (!route) {
      continue;
    }
    fakeModules[`../${feature.name}/${file}`] = {
      route,
      Page: () => null,
      permission: /export const permission: Permission = "([^"]+)"/.exec(text)?.[1],
      nav: /export const nav\b/.test(text)
        ? {
            section: "home",
            label: { message: route },
            icon: () => null,
            isOperatorOnly: /isOperatorOnly:\s*true/.test(text),
            isCloudOnly: /isCloudOnly:\s*true/.test(text),
          }
        : undefined,
    };
  }
}
const pages = collectPages(fakeModules as Parameters<typeof collectPages>[0]);
const items = navItemsOf(pages);
const patterns = permissionPatternsOf(pages);
const permissionOfPath = (pathname: string) => permissionOf(patterns, pathname);
const { canDo } = await import("./can.ts");
const { modeStore } = await import("./mode.ts");
const { productStore } = await import("./product.ts");
const { productsQuery } = await import("./product.queries.ts");
const { planNamesQuery } = await import("../licenses/licenses.names.tsx");
const { Page: LicensesPage } = await import("../licenses/licenses.page.tsx");
const { licensesQuery, NO_FILTERS } = await import("../licenses/licenses.queries.ts");
const { Page: PlansPage } = await import("../plans/plans.page.tsx");
const { plansQuery } = await import("../plans/plans.queries.ts");
const { Page: WebhooksPage } = await import("../webhooks/webhooks.page.tsx");
const { webhooksQuery } = await import("../webhooks/webhooks.queries.ts");
const { Page: TrialsPage } = await import("../trials/trials.page.tsx");
const { trialsQuery } = await import("../trials/trials.queries.ts");
const { Page: ApiKeysPage } = await import("../api-keys/api-keys.page.tsx");
const { apiKeysQuery } = await import("../api-keys/api-keys.queries.ts");
const { Page: CustomersPage } = await import("../customers/customers.page.tsx");
const { customersQuery } = await import("../customers/customers.queries.ts");
const { Page: SettingsPage } = await import("../settings/settings.page.tsx");

after(() => {
  modeStore.set("test");
  productStore.set("ven_1", null);
});

const labels = (role: Role, mode: "test" | "live", isOperator = false) =>
  navFor(items, role, mode, isOperator).map((item) => item.path);

test("Billing shows only in cloud and only to the owner", () => {
  assert.ok(!labels("owner", "test").includes("/billing"));
  assert.ok(navFor(items, "owner", "test", false, true).some((item) => item.path === "/billing"));
  assert.ok(!navFor(items, "admin", "test", false, true).some((item) => item.path === "/billing"));
  assert.equal(permissionOfPath("/billing"), "billing:read");
});

test("the menu keeps only the pages whose data the role can read", () => {
  const owner = labels("owner", "test");
  assert.ok(owner.includes("/sales/stripe"));
  assert.ok(owner.includes("/organization/users"));
  assert.ok(owner.includes("/trust"));

  const admin = labels("admin", "test");
  assert.ok(admin.includes("/organization/users"));
  assert.ok(!admin.includes("/sales/stripe"));
  assert.ok(!admin.includes("/trust"));

  const developer = labels("developer", "test");
  assert.ok(developer.includes("/developers/api-keys"));
  assert.ok(developer.includes("/developers/webhooks"));
  assert.ok(!developer.includes("/organization/users"));
  assert.ok(!developer.includes("/brand"));

  const sales = labels("sales", "test");
  assert.ok(sales.includes("/sales"));
  assert.ok(sales.includes("/sales/trials"));
  assert.ok(sales.includes("/sales/contacts"));
  assert.ok(sales.includes("/developers/logs"));
  assert.ok(!sales.includes("/developers/webhooks"));
  assert.ok(!sales.includes("/developers/api-keys"));
  assert.ok(!sales.includes("/developers/simulator"));
  assert.ok(sales.includes("/plans"));

  const support = labels("support", "test");
  assert.ok(support.includes("/plans"));
  assert.ok(support.includes("/sales/contacts"));
  assert.ok(!support.includes("/sales/payment-links"));

  const viewer = labels("viewer", "test");
  assert.ok(viewer.includes("/licenses"));
  assert.ok(viewer.includes("/customers"));
  assert.ok(viewer.includes("/developers/logs"));
  assert.ok(!viewer.includes("/sales/contacts"));
  assert.ok(!viewer.includes("/activations"));
  assert.ok(!viewer.includes("/organization/users"));
});

test("a user without a membership sees no vendor page and an operator sees only the instance pages", () => {
  assert.deepEqual(labels("none", "test"), []);
  assert.deepEqual(labels("none", "test", true), [
    "/organization/backups",
    "/organization/instance",
    "/organization/license",
    "/organization/updates",
  ]);
});

test("a page asks for the read permission of its data and detail routes share it", () => {
  assert.equal(permissionOfPath("/licenses"), "licenses:manage");
  assert.equal(permissionOfPath("/licenses/lic_123"), "licenses:manage");
  assert.equal(permissionOfPath("/plans/new"), "plans:manage");
  assert.equal(permissionOfPath("/sales/stripe"), "stripe:manage");
  assert.equal(permissionOfPath("/"), null);
  assert.equal(permissionOfPath("/profile"), null);
});

test("a write needs the level of the role in the mode it acts on", () => {
  assert.equal(canDo("developer", "test", "webhooks:manage"), true);
  assert.equal(canDo("developer", "live", "webhooks:manage"), false);
  assert.equal(canDo("developer", "live", "webhooks:manage", "read"), true);
  assert.equal(canDo("developer", "test", "products:manage", "write", "live"), false);
  assert.equal(canDo("support", "test", "products:manage", "read"), true);
  assert.equal(canDo("viewer", "test", "licenses:manage"), false);
  assert.equal(canDo("none", "test", "licenses:manage", "read"), false);
  assert.equal(canDo("sales", "test", "plans:manage", "read"), true);
  assert.equal(canDo("sales", "test", "plans:manage"), false);
});

test("the licenses list offers issuing and bulk changes only to roles that can write", () => {
  const html = (role: Role) =>
    render(LicensesPage, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(planNamesQuery.queryKey, infinite([]));
        client.setQueryData(licensesQuery({ ...NO_FILTERS, productId: null, q: "" }).queryKey, infinite([]));
      },
    });
  for (const role of ["owner", "admin", "developer", "sales"] as const) {
    assert.match(html(role), /Issue license/, role);
  }
  for (const role of ["support", "viewer"] as const) {
    assert.doesNotMatch(html(role), /Issue license|Change many/, role);
  }
});

test("the customers list hides New customer from read-only roles", () => {
  const html = (role: Role) =>
    render(CustomersPage, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(customersQuery("", false).queryKey, infinite([]));
      },
    });
  assert.match(html("sales"), /New customer/);
  assert.doesNotMatch(html("viewer"), /New customer/);
  assert.doesNotMatch(html("support"), /New customer/);
});

test("plans can be created by owner, admin and developer only", () => {
  const html = (role: Role) =>
    render(PlansPage, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(plansQuery(null, false).queryKey, infinite([]));
      },
    });
  assert.match(html("developer"), /New plan/);
  assert.doesNotMatch(html("support"), /New plan/);
  assert.doesNotMatch(html("viewer"), /New plan/);
});

test("a developer cannot create webhooks or keys in live mode", () => {
  modeStore.set("live");
  const hooks = render(WebhooksPage, {
    seed: (client) => {
      seedMe(client, "developer");
      client.setQueryData(webhooksQuery("live").queryKey, infinite([]));
    },
  });
  assert.doesNotMatch(hooks, /New webhook/);
  const keys = render(ApiKeysPage, {
    seed: (client) => {
      seedMe(client, "developer");
      client.setQueryData(apiKeysQuery("live").queryKey, infinite([]));
    },
  });
  assert.doesNotMatch(keys, /Create key/);
  modeStore.set("test");
  const testKeys = render(ApiKeysPage, {
    seed: (client) => {
      seedMe(client, "developer");
      client.setQueryData(apiKeysQuery("test").queryKey, infinite([]));
    },
  });
  assert.match(testKeys, /Create key/);
});

test("settings are read-only below admin and the test data purge belongs to the owner", () => {
  const html = (role: Role) =>
    render(SettingsPage, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(["vendor-settings"], { settings: [] });
      },
    });
  assert.match(html("owner"), /Delete test data/);
  assert.doesNotMatch(html("admin"), /Delete test data/);
  assert.doesNotMatch(html("viewer"), /Delete test data/);
});

test("sales starts a trial from the product list every role can read", () => {
  productStore.set("ven_1", "prod_1");
  const html = render(TrialsPage, {
    seed: (client) => {
      seedMe(client, "sales");
      client.setQueryData(planNamesQuery.queryKey, infinite([]));
      client.setQueryData(trialsQuery("prod_1").queryKey, infinite([]));
    },
  });
  assert.match(html, /Start a trial/);
});

test("a refused product list reaches the selector instead of an empty list", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(new Response(JSON.stringify({ code: "forbidden" }), { status: 403 }))) as unknown as typeof fetch;
  try {
    await assert.rejects(client.fetchQuery(productsQuery("ven_1")), (error: unknown) => {
      return error instanceof ApiError && error.status === 403;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("Delete vendor is a cloud page and does not show in self-hosted", () => {
  assert.ok(navFor(items, "owner", "test", false, true).some((item) => item.path === "/organization/delete"));
  assert.ok(!navFor(items, "owner", "test", false, false).some((item) => item.path === "/organization/delete"));
});
