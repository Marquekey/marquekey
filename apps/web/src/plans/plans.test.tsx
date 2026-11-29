import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";
import type { Plan } from "./plans.queries.ts";

const { Page: PlansPage } = await import("./plans.page.tsx");
const { Page: EditPlanPage } = await import("./plans.edit.page.tsx");
const { plansQuery, planQuery, planOfflineLifeQuery } = await import("./plans.queries.ts");
const { featuresQuery, limitsQuery } = await import("../products/products.queries.ts");
const { productsQuery } = await import("../infra/product.queries.ts");

const PLAN: Plan = {
  id: "plan_1",
  productId: "prod_1",
  slug: "pro",
  name: "Pro",
  labels: {},
  kind: "standard",
  isSystem: false,
  sellable: true,
  licensingModel: "node_locked",
  maxActivations: 3,
  documentSeconds: 30 * 86_400,
  offlineDocumentSeconds: null,
  graceSeconds: 7 * 86_400,
  holdsPlaceUntilExpiry: false,
  termDefault: "fixed",
  features: ["sso"],
  wildcard: false,
  limits: { seats: 10 },
  metadata: null,
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

test("the plan list shows terms and the copy to live action in test mode", () => {
  const html = render(PlansPage, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(plansQuery(null, false).queryKey, infinite([PLAN]));
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
    },
  });
  assert.match(html, /Pro/);
  assert.match(html, /Acme Server/);
  assert.match(html, /Fixed term/);
  assert.match(html, /Copy to live/);
  assert.match(html, /1 features|1 feature/);
});

test("the plan editor lists catalog features and limits with the current values", () => {
  const html = render(EditPlanPage, {
    params: { id: "plan_1" },
    seed: (client) => {
      seedMe(client);
      client.setQueryData(planQuery("plan_1").queryKey, PLAN);
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
      client.setQueryData(
        featuresQuery("prod_1").queryKey,
        infinite([
          { id: "f1", code: "sso", labels: { en: "Single sign-on" }, sellable: true, archivedAt: null },
          { id: "f2", code: "audit", labels: {}, sellable: true, archivedAt: null },
        ]),
      );
      client.setQueryData(
        limitsQuery("prod_1").queryKey,
        infinite([{ id: "l1", code: "seats", featureCode: null, unit: "seats", labels: {}, archivedAt: null }]),
      );
    },
  });
  assert.match(html, /Single sign-on/);
  assert.match(html, /audit/);
  assert.match(html, /value="10"/);
  assert.match(html, /Save plan/);
});

function renderEditor(seedLimits: ((client: import("@tanstack/react-query").QueryClient) => void) | null) {
  return render(EditPlanPage, {
    params: { id: "plan_1" },
    seed: (client) => {
      seedMe(client);
      client.setQueryData(planQuery("plan_1").queryKey, PLAN);
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
      client.setQueryData(featuresQuery("prod_1").queryKey, infinite([]));
      seedLimits?.(client);
    },
  });
}

const saveButton = (html: string) =>
  html.match(/<button[^>]*type="submit"[^>]*>(?:(?!<\/button>).)*Save plan/s)?.[0] ?? "";

test("the plan editor blocks saving until the whole limits catalog is loaded", () => {
  assert.match(saveButton(renderEditor(null)), / disabled=""/);
  const loaded = renderEditor((client) =>
    client.setQueryData(
      limitsQuery("prod_1").queryKey,
      infinite([{ id: "l1", code: "seats", featureCode: null, unit: "seats", labels: {}, archivedAt: null }]),
    ),
  );
  assert.doesNotMatch(saveButton(loaded), / disabled=""/);
  const partial = renderEditor((client) =>
    client.setQueryData(limitsQuery("prod_1").queryKey, {
      pages: [{ data: [], nextCursor: "next" }],
      pageParams: [null],
    }),
  );
  assert.match(saveButton(partial), / disabled=""/);
});

test("the plan shows the offline life it really gets and warns when the certificate cuts it", () => {
  const life = {
    requestedSeconds: 365 * 86_400,
    effectiveSeconds: 100 * 86_400,
    boundedBy: "certificate" as const,
    renewsCertificate: false,
    certificateExpiresAt: "2027-01-01T00:00:00Z",
  };
  const html = renderEditor((client) => client.setQueryData(planOfflineLifeQuery("plan_1").queryKey, life));
  assert.match(html, /Instances without network get 100 days for now/);
  const renewed = renderEditor((client) =>
    client.setQueryData(planOfflineLifeQuery("plan_1").queryKey, {
      ...life,
      effectiveSeconds: 365 * 86_400,
      boundedBy: null,
      renewsCertificate: true,
    }),
  );
  assert.match(renewed, /The issuer certificate is renewed ahead/);
});

test("a reseller plan edits the ceiling of the reseller and hides what only a license has", () => {
  const reseller: Plan = { ...PLAN, kind: "reseller", metadata: { reseller: { topology: "server" } } };
  const html = render(EditPlanPage, {
    params: { id: "plan_1" },
    seed: (client) => {
      seedMe(client);
      client.setQueryData(planQuery("plan_1").queryKey, reseller);
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
      client.setQueryData(featuresQuery("prod_1").queryKey, infinite([]));
      client.setQueryData(limitsQuery("prod_1").queryKey, infinite([]));
    },
  });
  assert.match(html, /Ceiling of the reseller/);
  assert.match(html, /Where the reseller runs/);
  assert.doesNotMatch(html, /Offline document life/);
  assert.doesNotMatch(html, /Metadata/);
});

test("a reseller never gets Copy to live: the API keeps a reseller in one mode", async () => {
  const { seedVendorMe } = await import("../infra/testing.tsx");
  const html = render(PlansPage, {
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      client.setQueryData(plansQuery(null, false).queryKey, infinite([PLAN]));
      client.setQueryData(["reseller-catalog"], {
        product: { id: "prod_1", name: "Acme Server", slug: "acme" },
        features: [],
        limits: [],
        maxActivations: null,
      });
    },
  });
  assert.match(html, /Pro/);
  assert.match(html, /Acme Server/);
  assert.match(html, /New plan/);
  assert.doesNotMatch(html, /Copy to live/);
});

test("a reseller admin builds its plan on the product it resells, with the features and limits of its ceiling", async () => {
  const { seedVendorMe } = await import("../infra/testing.tsx");
  const { Page: NewPlanPage } = await import("./plans.new.page.tsx");
  const { resellerCatalogQuery } = await import("../infra/product-catalog.ts");
  const html = render(NewPlanPage, {
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      client.setQueryData(resellerCatalogQuery.queryKey, {
        product: { id: "prod_1", name: "Acme Server", slug: "acme" },
        features: [{ id: "f1", code: "sso", labels: { en: "Single sign-on" }, sellable: true, archivedAt: null }],
        limits: [{ id: "l1", code: "seats", featureCode: null, unit: "seats", labels: {}, archivedAt: null, max: 50 }],
        maxActivations: 10,
      });
    },
  });
  assert.match(html, /<option value="prod_1" selected="">Acme Server<\/option>/);
  assert.match(html, /Single sign-on/);
  assert.match(html, /seats/);
  assert.doesNotMatch(html, /Choose a product to see its features/);
});

test("a new plan offers the right to resell only to a vendor whose license includes resellers", async () => {
  const { seedVendorMe } = await import("../infra/testing.tsx");
  const { Page: NewPlanPage } = await import("./plans.new.page.tsx");
  const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");
  const capabilities = (status: "enabled" | "locked") => ({
    items: [
      { capability: "resellers.issuers", status, tier: "enterprise", scope: "vendor", limitKey: null, limit: null },
    ],
    upgradeUrl: null,
    state: "valid",
  });
  const vendor = (status: "enabled" | "locked") =>
    render(NewPlanPage, {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(capabilitiesQuery.queryKey, capabilities(status) as never);
        client.setQueryData(productsQuery("ven_1").queryKey, []);
      },
    });
  assert.match(vendor("enabled"), /<option value="reseller">The right to resell this product<\/option>/);
  const locked = vendor("locked");
  assert.match(locked, /<option value="reseller" disabled="">The right to resell this product<\/option>/);
  assert.match(locked, /Reseller plans are not included/);
  const reseller = render(NewPlanPage, {
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      client.setQueryData(capabilitiesQuery.queryKey, capabilities("enabled") as never);
    },
  });
  assert.doesNotMatch(reseller, /The right to resell this product/);
});

test("a reseller plan never sends the floating model chosen before switching the kind", async () => {
  const { licensingModelChange } = await import("./plans.editor.tsx");
  assert.deepEqual(licensingModelChange("reseller", "floating", "node_locked"), {});
  assert.deepEqual(licensingModelChange("license", "floating", "node_locked"), { licensingModel: "floating" });
  assert.deepEqual(licensingModelChange("license", "node_locked", "node_locked"), {});
});
