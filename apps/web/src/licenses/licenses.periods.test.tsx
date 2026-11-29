import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../infra/testing.tsx";
import type { UsagePeriod } from "./licenses.queries.ts";

const { BreakdownView, LicensePeriods } = await import("./licenses.periods.tsx");
const { periodsQuery } = await import("./licenses.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const period: UsagePeriod = {
  id: "upd_1",
  licenseId: "lic_1",
  meterId: "mtr_1",
  meterKey: "servers",
  meterLabels: { en: "Servers" },
  meterUnitLabels: {},
  subscriptionId: null,
  startsAt: "2026-10-01T00:00:00Z",
  endsAt: "2026-11-01T00:00:00Z",
  status: "open",
  billingPath: null,
  daily: { "2026-10-01": 4, "2026-10-02": 12 },
  observedMax: 12,
  estimated: false,
  included: 5,
  prepaidQuantity: 2,
  overageUnits: 5,
  unitPrice: 200,
  charge: 1000,
  currency: "usd",
  overrideValue: null,
  overrideReason: null,
  disputedAt: null,
  disputeMessage: null,
  disputeResolvedAt: null,
  disputeResolution: null,
  holdOnDispute: false,
  anomalies: [],
  invoices: [],
  lateReports: 0,
  closedAt: null,
};

function capability(status: "enabled" | "locked") {
  return {
    state: "valid",
    upgradeUrl: "https://example.test/pricing",
    items: [{ capability: "usage.metering", tier: "enterprise", scope: "vendor", status, limitKey: null, limit: null }],
  };
}

function seed(items: UsagePeriod[], status: "enabled" | "locked" = "enabled") {
  return (client: QueryClient) => {
    client.setQueryData(periodsQuery("lic_1").queryKey, infinite(items));
    client.setQueryData(capabilitiesQuery.queryKey, capability(status) as never);
  };
}

test("a period shows its chart, its figures and the charge if it closed now", () => {
  const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([period]),
  });
  assert.match(html, /Servers/);
  assert.match(html, /aria-label="Daily usage of servers"/);
  assert.match(html, /Charge if it closed now/);
  assert.match(html, /\$10\.00/);
  assert.match(html, /Observed peak/);
});

test("a dispute shows the customer message and, once invoiced, points to Stripe for a refund", () => {
  const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([
      {
        ...period,
        status: "invoiced",
        disputedAt: "2026-10-20T00:00:00Z",
        disputeMessage: "We never ran that many",
        invoices: [
          { kind: "separate_invoice", stripeInvoiceId: "in_123", stripeAccountId: "acct_1", amount: 1000, units: 5 },
        ],
      },
    ]),
  });
  assert.match(html, /The customer disputed this period/);
  assert.match(html, /We never ran that many/);
  assert.match(html, /in_123/);
  assert.match(html, /Refund or credit in Stripe/);
  assert.match(html, /Previous periods/);
});

test("the actions follow the state of the period and the license", () => {
  const disputed = { ...period, disputedAt: "2026-10-20T00:00:00Z", disputeMessage: "x" };
  const open = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([disputed]),
  });
  assert.match(open, /Override usage/);
  assert.match(open, /Resolve dispute/);
  const failed = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([{ ...period, status: "failed" }]),
  });
  assert.match(failed, /Retry billing/);
  assert.doesNotMatch(failed, /Override usage/);
  const locked = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([period], "locked"),
  });
  assert.match(locked, /need a license with usage metering/);
  assert.doesNotMatch(locked, /Override usage/);
  assert.match(locked, /Not billed without a license with usage metering/);
  assert.doesNotMatch(locked, /Charge if it closed now/);
  assert.match(locked, /Observed peak/);
});

test("without periods the panel explains where meters are created", () => {
  const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([]),
  });
  assert.match(html, /No meter measures this license yet/);
});

test("a period offers the chart by instance, names its anomalies and links its invoices to Stripe", () => {
  const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([
      {
        ...period,
        status: "invoiced",
        anomalies: [{ kind: "counter_stale", at: "2026-10-05T00:00:00Z" }],
        invoices: [
          { kind: "separate_invoice", stripeInvoiceId: "in_123", stripeAccountId: "acct_1", amount: 1000, units: 5 },
        ],
      },
    ]),
  });
  assert.match(html, /Usage by instance/);
  assert.match(html, /aria-expanded="false"/);
  const controls = html.match(/aria-controls="([^"]+)"/)?.[1] ?? "";
  assert.ok(controls !== "" && html.includes(`id="${controls}"`));
  assert.match(html, /Stopped sending the counter/);
  assert.doesNotMatch(html, />counter_stale</);
  assert.match(html, /href="https:\/\/dashboard\.stripe\.com\/acct_1\/test\/invoices\/in_123"/);
  assert.match(html, /opens Stripe in a new tab/);
  assert.match(html, /Dashed line: 7 included and prepaid/);
});

test("a period with late reports flags them without opening the breakdown, with the count in the plural", () => {
  const one = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([{ ...period, status: "invoiced", lateReports: 1 }]),
  });
  assert.match(one, /Late report/);
  assert.match(one, /1 report arrived after the grace ended and does not change the period/);
  const many = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([{ ...period, status: "invoiced", lateReports: 3 }]),
  });
  assert.match(many, /3 reports arrived after the grace ended and do not change the period/);
  const none = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: seed([period]),
  });
  assert.doesNotMatch(none, /Late report/);
});

test("the breakdown draws one chart per instance and says how many were left out", () => {
  const html = render(() => (
    <BreakdownView
      data={{
        periodId: "upd_1",
        meterKey: "servers",
        activations: [
          { activationId: "act_1", hostname: "node-a", peak: 8, daily: { "2026-10-01": 8 } },
          { activationId: "act_2", hostname: null, peak: 4, daily: { "2026-10-01": 4 } },
        ],
        totalActivations: 5,
        lateReports: 2,
      }}
    />
  ));
  assert.match(html, /node-a/);
  assert.match(html, /act_2/);
  assert.match(html, /aria-label="Daily usage of servers on node-a"/);
  assert.match(html, /Showing 2 of 5 instances, those with the highest peak/);
});

test("in an environment the Stripe invoice link goes to the test dashboard and two anomalies of one pass keep their own keys", async () => {
  const { modeStore } = await import("../infra/mode.ts");
  const at = "2026-10-05T00:00:00Z";
  const withInvoice: UsagePeriod = {
    ...period,
    invoices: [{ kind: "overage", stripeAccountId: "acct_1", stripeInvoiceId: "in_1" }] as never,
    anomalies: [
      { kind: "counter_stale", at, detail: { ref: "act_1" } },
      { kind: "counter_stale", at, detail: { ref: "act_2" } },
    ],
  };
  const { anomalyKey } = await import("./licenses.periods.tsx");
  assert.equal(new Set(withInvoice.anomalies.map(anomalyKey)).size, 2);
  modeStore.set("e_staging" as never);
  try {
    const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
      seed: seed([withInvoice]),
    });
    assert.match(html, /dashboard\.stripe\.com\/acct_1\/test\/invoices\/in_1/);
  } finally {
    modeStore.set("test");
  }
});

test("more periods load with the house button, which shows its own loading state", () => {
  const html = render(() => <LicensePeriods licenseId="lic_1" productId="prod_1" resellerId={null} />, {
    seed: (client) => {
      seed([period])(client);
      client.setQueryData(periodsQuery("lic_1").queryKey, {
        pages: [{ data: [period], nextCursor: "c1" }],
        pageParams: [null],
      });
    },
  });
  assert.match(html, /Load more/);
});
