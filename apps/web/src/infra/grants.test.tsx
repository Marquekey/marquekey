import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ProductGrant } from "./session.ts";
import { infinite, render, seedVendorMe } from "./testing.tsx";

const { hasAccess, subjectOf } = await import("./can.ts");
const { navFor, navItemsOf } = await import("./nav.ts");
const { collectPages } = await import("@marquekey/ui/page-modules.ts");
const { productStore } = await import("./product.ts");
const { planNamesQuery } = await import("../licenses/licenses.names.tsx");
const { Page: LicensesPage } = await import("../licenses/licenses.page.tsx");
const { licensesQuery, NO_FILTERS } = await import("../licenses/licenses.queries.ts");

after(() => productStore.set("ven_1", null));

const SALES: ProductGrant = {
  productId: "prod_a",
  levels: { "licenses:manage": "full", "customers:manage": "full", "licenses:operate": "full", "plans:manage": "read" },
};
const DEVELOPER: ProductGrant = {
  productId: "prod_a",
  levels: { "licenses:manage": "test", "customers:manage": "test", "plans:manage": "test", "products:manage": "read" },
};

const SRC = fileURLToPath(new URL("..", import.meta.url));
const modules: Record<string, unknown> = {};
for (const feature of ["licenses", "customers", "plans", "products", "users"]) {
  for (const file of readdirSync(join(SRC, feature)).filter((name) => name.endsWith(".page.tsx"))) {
    const text = readFileSync(join(SRC, feature, file), "utf8");
    const route = /export const route = "([^"]+)"/.exec(text)?.[1];
    if (route && /export const nav\b/.test(text)) {
      modules[`../${feature}/${file}`] = {
        route,
        Page: () => null,
        permission: /export const permission: Permission = "([^"]+)"/.exec(text)?.[1],
        nav: { section: "home", label: { message: route }, icon: () => null },
      };
    }
  }
}
const items = navItemsOf(collectPages(modules as Parameters<typeof collectPages>[0]));

const licenses = (grants: ProductGrant[], role: "none" | "viewer", productId: string | null) => {
  productStore.set("ven_1", productId);
  return render(LicensesPage, {
    seed: (client) => {
      seedVendorMe(client, { role, grants });
      client.setQueryData(planNamesQuery.queryKey, infinite([]));
      client.setQueryData(licensesQuery({ ...NO_FILTERS, productId, q: "" }).queryKey, infinite([]));
    },
  });
};

test("a member with role none and a product grant gets the panel and the menu of that product", () => {
  const subject = subjectOf({ role: "none", resellerId: null, grants: [DEVELOPER] });
  assert.equal(hasAccess(subject), true);
  assert.equal(hasAccess(subjectOf({ role: "none", resellerId: null, grants: [] })), false);
  const menu = navFor(items, subject, "test", false, false, "prod_a").map((item) => item.path);
  assert.ok(menu.includes("/licenses"));
  assert.ok(menu.includes("/customers"));
  assert.ok(!menu.includes("/organization/users"));
  assert.match(licenses([DEVELOPER], "none", "prod_a"), /Issue license/);
  assert.doesNotMatch(licenses([DEVELOPER], "none", "prod_b"), /Issue license/);
});

test("a viewer with a sales grant issues licenses in that product and not in another", () => {
  assert.match(licenses([SALES], "viewer", "prod_a"), /Issue license/);
  assert.match(licenses([SALES], "viewer", null), /Issue license/);
  assert.doesNotMatch(licenses([SALES], "viewer", "prod_b"), /Issue license/);
  assert.doesNotMatch(licenses([], "viewer", "prod_a"), /Issue license/);
});

test("a member whose grant only reads the simulator never gets Stop and deactivate, nor the bell the API rejects", async () => {
  const { RunSummary } = await import("../simulator/simulator.summary.tsx");
  const { RULES } = await import("./testing.tsx");
  const { ruleAllows } = await import("./can.ts");
  const READER: ProductGrant = { productId: "prod_a", levels: { "simulator:run": "read", "licenses:manage": "read" } };
  const run = {
    id: "sim_1",
    productId: "prod_a",
    licenseId: "lic_1",
    scenario: "steady",
    instances: 3,
    minutes: 5,
    usageProfile: "flat",
    status: "running",
    cancelRequested: false,
    summary: null,
    createdAt: "2026-10-01T00:00:00Z",
    startedAt: null,
    endedAt: null,
  } as unknown as Parameters<typeof RunSummary>[0]["run"];
  const summary = (role: "none" | "owner", grants: ProductGrant[]) =>
    render(() => <RunSummary run={run} onCancel={() => {}} isCancelling={false} />, {
      seed: (client) => seedVendorMe(client, { role, grants }),
    });
  assert.doesNotMatch(summary("none", [READER]), /Stop and deactivate/);
  assert.match(summary("none", [{ ...READER, levels: { "simulator:run": "full" } }]), /Stop and deactivate/);
  assert.match(summary("owner", []), /Stop and deactivate/);
  const bell = RULES.find((rule) => rule.operationId === "notifications.getUnreadCount");
  const reader = subjectOf({ role: "none", resellerId: null, grants: [READER] });
  assert.equal(ruleAllows(bell, reader, "test", true, null), false);
  assert.equal(ruleAllows(bell, subjectOf({ role: "viewer", resellerId: null }), "test", true, null), true);
});

test("the simulator reads the settings limits only for a member the API lets read the settings", async () => {
  const { Page: SimulatorPage } = await import("../simulator/simulator.page.tsx");
  const RUNNER: ProductGrant = { productId: "prod_a", levels: { "simulator:run": "full" } };
  const settingsRead = (role: "none" | "owner", grants: ProductGrant[]) => {
    let enabled: unknown;
    render(SimulatorPage, {
      seed: (client) => {
        seedVendorMe(client, { role, grants });
        client.getQueryCache().subscribe((event) => {
          if (event.query.queryKey[0] === "vendor-settings") {
            enabled = (event.query.options as { enabled?: unknown }).enabled;
          }
        });
      },
    });
    return enabled;
  };
  assert.equal(settingsRead("none", [RUNNER]), false);
  assert.equal(settingsRead("owner", []), true);
});
