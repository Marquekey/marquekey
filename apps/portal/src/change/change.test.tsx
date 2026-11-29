import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, DETAIL } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { ChangeOptions, PortalLicenseDetail } from "../infra/types.ts";

const { Page } = await import("./change.page.tsx");
const { changeOptionsQuery, licenseQuery, meQuery } = await import("../infra/queries.ts");

const OPTIONS: ChangeOptions = {
  currency: "usd",
  instancesMax: 10,
  intervals: [
    { interval: "P1M", months: 1, discountPercent: 0 },
    { interval: "P1Y", months: 12, discountPercent: 20 },
  ],
  supportLevels: [
    { slug: "community", rank: 0, name: "Community", channels: null, monthlyAmount: 0 },
    { slug: "priority", rank: 1, name: "Priority", channels: "Email", monthlyAmount: 5000 },
  ],
  perpetualAddons: [],
};

function seed(license: PortalLicenseDetail, options: ChangeOptions = OPTIONS) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(licenseQuery(license.id).queryKey, license);
    client.setQueryData(changeOptionsQuery(license.id).queryKey, options);
  };
}

const PARAMS = { slug: "acme", licenseId: "lic_1" };

test("a manager of a subscription sees the change form with the real periods and support levels", () => {
  const html = render(Page, { params: PARAMS, seed: seed(DETAIL) });
  assert.match(html, /Change your subscription/);
  assert.match(html, /Preview the change/);
  assert.match(html, /<option value="P1Y"[^>]*>Yearly<\/option>/);
  assert.match(html, /<option value="priority"[^>]*>Priority<\/option>/);
  assert.match(html, /<button[^>]*\sdisabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Preview the change/);
});

test("a viewer gets no form, only the explanation", () => {
  const viewer = { ...DETAIL, isManager: false, canChange: false, canManageBilling: false };
  const html = render(Page, { params: PARAMS, seed: seed(viewer) });
  assert.match(html, /This license cannot be changed here/);
  assert.match(html, /Ask a manager of Initech/);
  assert.doesNotMatch(html, /Preview the change/);
});

test("a perpetual license can add instances and support", () => {
  const perpetual = { ...DETAIL, term: "perpetual" as const, canChange: false, canExtend: true, canAddSupport: true };
  const html = render(Page, { params: PARAMS, seed: seed(perpetual) });
  assert.match(html, /Add instances/);
  assert.match(html, /Add support/);
  assert.match(html, /<option value="priority"[^>]*>Priority<\/option>/);
  assert.doesNotMatch(html, /<option value="community"/);
  assert.doesNotMatch(html, /Change your subscription/);
});

test("a perpetual without extra instances on sale raises only its limits", () => {
  const perpetual = { ...DETAIL, term: "perpetual" as const, canChange: false, canExtend: true };
  const options: ChangeOptions = {
    ...OPTIONS,
    instancesMax: perpetual.maxActivations,
    perpetualAddons: [{ id: "add_1", label: "Seats", unitOnce: 5000, maxUnits: 10, units: 2 }],
  };
  const html = render(Page, { params: PARAMS, seed: seed(perpetual, options) });
  assert.doesNotMatch(html, /Add instances/);
  assert.match(html, /Raise limits/);
  assert.match(html, /<input[^>]*min="2"[^>]*max="10"[^>]*value="2"/);
  assert.match(html, /You have 2\. Each extra unit costs \$50\.00 per instance\./);
  assert.match(html, /<button[^>]*\sdisabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Continue to payment/);
});

test("a license with a scheduled change says when it takes effect instead of the form", () => {
  const scheduled = {
    ...DETAIL,
    canChange: false,
    scheduledChange: {
      effectiveAt: "2026-12-01T00:00:00.000Z",
      instances: 1,
      storePlanId: null,
      interval: null,
      supportLevel: "community",
    },
  };
  const html = render(Page, { params: PARAMS, seed: seed(scheduled) });
  assert.match(html, /A change is scheduled for Dec 1, 2026\./);
  assert.doesNotMatch(html, /This license cannot be changed here/);
  assert.doesNotMatch(html, /Preview the change/);
});
