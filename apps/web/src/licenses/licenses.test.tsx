import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe, seedVendorMe } from "../infra/testing.tsx";
import type { License, LicenseDetail } from "./licenses.queries.ts";

const { Page: LicensesPage } = await import("./licenses.page.tsx");
const { Page: LicensePage } = await import("./licenses.detail.page.tsx");
const queries = await import("./licenses.queries.ts");
const { planNamesQuery } = await import("./licenses.names.tsx");
const { customerQuery } = await import("../customers/customers.queries.ts");
const { planQuery } = await import("../plans/plans.queries.ts");
const { termsDiff } = await import("./licenses.terms.tsx");

const LICENSE: License = {
  id: "lic_1",
  productId: "prod_1",
  customerId: "cus_1",
  resellerId: null,
  planId: "plan_1",
  status: "active",
  suspensionReason: null,
  term: "fixed",
  contractEndsAt: "2027-01-01T00:00:00Z",
  paidThroughAt: null,
  scheduledMaxActivations: null,
  revision: 2,
  overLimit: [{ limit: "seats", used: 12, max: 10 }],
  overLimitSince: null,
  metadata: null,
  keyPrefix: "mk_lic_abc",
  overrides: {
    featuresAdd: ["audit"],
    featuresRemove: ["sso"],
    limits: { seats: 20 },
    maxActivations: null,
    documentSeconds: null,
    graceSeconds: null,
  },
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

const DETAIL: LicenseDetail = {
  ...LICENSE,
  deletable: true,
  deleteBlockedBy: [],
  effective: {
    features: ["audit", "reports"],
    limits: { seats: 20 },
    maxActivations: 3,
    documentSeconds: 2_592_000,
    graceSeconds: 604_800,
  },
};

const PLAN = {
  id: "plan_1",
  productId: "prod_1",
  slug: "pro",
  name: "Pro",
  labels: {},
  kind: "standard",
  isSystem: false,
  sellable: true,
  licensingModel: "node_locked" as const,
  maxActivations: 3,
  documentSeconds: 2_592_000,
  offlineDocumentSeconds: null,
  graceSeconds: 604_800,
  holdsPlaceUntilExpiry: false,
  termDefault: "fixed" as const,
  features: ["sso", "reports"],
  wildcard: false,
  limits: { seats: 10 },
  metadata: null,
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

function seedNames(client: import("@tanstack/react-query").QueryClient) {
  client.setQueryData(customerQuery("cus_1").queryKey, {
    id: "cus_1",
    name: "Globex",
    resellerId: null,
    externalRef: null,
    notes: null,
    archivedAt: null,
    contacts: [],
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
  });
  client.setQueryData(planNamesQuery.queryKey, infinite([PLAN]));
}

test("the license list shows customer, plan, status and the over-limit flag", () => {
  const html = render(LicensesPage, {
    seed: (client) => {
      seedMe(client);
      seedNames(client);
      client.setQueryData(queries.licensesQuery({ ...queries.NO_FILTERS, q: "" }).queryKey, infinite([LICENSE]));
    },
  });
  assert.match(html, /Globex/);
  assert.match(html, /Pro/);
  assert.match(html, /Active/);
  assert.match(html, /Over limit/);
  assert.match(html, /href="\/licenses\/lic_1"/);
  assert.match(html, /Issue license/);
});

test("the license list reads its filters from the URL", () => {
  const html = render(LicensesPage, {
    search: { status: "active", overLimit: true },
    seed: (client) => {
      seedMe(client);
      seedNames(client);
      client.setQueryData(
        queries.licensesQuery({ ...queries.NO_FILTERS, status: "active", overLimit: true, q: "" }).queryKey,
        infinite([LICENSE]),
      );
    },
  });
  assert.match(html, /Globex/);
  assert.match(html, /<option value="active" selected/);
  assert.match(html, /type="checkbox"[^>]*checked/);
});

test("the license page shows the terms as a difference from the plan", () => {
  const html = render(LicensePage, {
    params: { id: "lic_1" },
    seed: (client) => {
      seedMe(client);
      seedNames(client);
      client.setQueryData(queries.licenseQuery("lic_1").queryKey, DETAIL);
      client.setQueryData(planQuery("plan_1").queryKey, PLAN);
    },
  });
  assert.match(html, /mk_lic_abc/);
  assert.match(html, /Globex/);
  assert.match(html, /Edit terms/);
  assert.match(html, /\+ audit/);
  assert.match(html, /- sso/);
  assert.match(html, /Over a limit/);
});

test("a reseller member does not get the Usage tab the API refuses to it", () => {
  const seedLicense = (client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) => {
    seedNames(client);
    client.setQueryData(queries.licenseQuery("lic_1").queryKey, DETAIL);
    client.setQueryData(planQuery("plan_1").queryKey, PLAN);
  };
  const vendor = render(LicensePage, {
    params: { id: "lic_1" },
    seed: (client) => {
      seedMe(client);
      seedLicense(client);
    },
  });
  assert.match(vendor, />Usage</);
  const reseller = render(LicensePage, {
    params: { id: "lic_1" },
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      seedLicense(client);
    },
  });
  assert.match(reseller, />Terms</);
  assert.doesNotMatch(reseller, />Usage</);
});

test("the terms difference marks added, removed and plan features and overridden limits", () => {
  const { featureRows, limitRows } = termsDiff(PLAN, DETAIL);
  assert.deepEqual(
    featureRows.map((row) => [row.code, row.source, row.isOn]),
    [
      ["audit", "added", true],
      ["reports", "plan", true],
      ["sso", "removed", false],
    ],
  );
  assert.deepEqual(limitRows, [{ code: "seats", planValue: 10, value: 20, isOverridden: true }]);
});

test("the send-key dialog says the key rotates and its button is destructive", async () => {
  const { SendKeyDialog } = await import("./licenses.actions.tsx");
  const html = render(() => (
    <SendKeyDialog
      productId="prod_1"
      open
      onClose={() => {}}
      send={{ error: null, isPending: false, mutate: () => {} }}
    />
  ));
  assert.match(html, /stops activating new instances/);
  assert.match(html, /bg-destructive[^>]*>Rotate and send key/);
});

test("the document tab uses singular forms for one day and translates the clamped limits", async () => {
  const { LicenseDocument } = await import("./licenses.document.tsx");
  const html = render(() => <LicenseDocument licenseId="lic_1" />, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(queries.documentQuery("lic_1").queryKey, {
        claims: {},
        src: "https://acme.test",
        lifeSeconds: { online: 86_400, offline: 2 * 86_400 },
        termsDigest: "abc",
        issuerActive: true,
        clamped: [{ limit: "seats", requested: null, signed: 5 }],
      });
    },
  });
  assert.match(html, />1 day online</);
  assert.match(html, />2 days without network</);
  assert.match(html, /seats \(unlimited to 5\)/);
});
