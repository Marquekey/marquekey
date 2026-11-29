import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, ME, render, seedMe } from "../infra/testing.tsx";
import type { CostConsole } from "./operator.costs.queries.ts";
import type { OperatorEvent } from "./operator.vendors.queries.ts";

const { KEY_STATUS_LABELS, SUBSCRIPTION_STATUS_LABELS, VENDOR_STATUS_LABELS, labelOf } = await import(
  "./operator.labels.ts"
);

const STATUSES = ["active", "read_only", "restricted", "suspended", "moving", "deleting", "deleted"];
const SUBSCRIPTIONS = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "canceled",
  "paused",
];
const KEYS = ["active", "retiring", "lost", "destroyed"];

test("every state the API sends has a label, and an unknown one falls back to its value", () => {
  for (const status of STATUSES) {
    assert.ok(VENDOR_STATUS_LABELS[status], status);
  }
  for (const status of SUBSCRIPTIONS) {
    assert.ok(SUBSCRIPTION_STATUS_LABELS[status], status);
  }
  for (const status of KEYS) {
    assert.ok(KEY_STATUS_LABELS[status], status);
  }
  assert.equal(labelOf(VENDOR_STATUS_LABELS, "new_state").message, "new_state");
});

const { VendorSheet } = await import("./operator.vendor-detail.tsx");
const { vendorQuery, operatorPlansQuery, vendorEventsQuery, operatorGrantsQuery } = await import(
  "./operator.vendors.queries.ts"
);
const { costConsoleQuery } = await import("./operator.costs.queries.ts");
const { Page: CostsPage } = await import("./operator.costs.page.tsx");
const { Page: VendorsPage } = await import("./operator.vendors.page.tsx");

const VENDOR = {
  id: "ven_9",
  name: "Globex",
  slug: "globex",
  status: "active",
  createdAt: "2026-10-01T00:00:00Z",
  plan: { planKey: "growth", name: "Growth", kind: "standard" },
  activeLicenses: 3,
  suspension: null,
  subscription: null,
  assignedBy: null,
  overLimitSince: null,
  usage: { activeLicenses: 3, products: 1, users: 2, domains: 0 },
  owners: [{ userId: "usr_a", email: "a@example.test", name: "A" }],
  members: [
    { userId: "usr_a", email: "a@example.test", role: "owner", isInstanceOperator: false },
    { userId: "usr_op", email: "op@example.test", role: "admin", isInstanceOperator: true },
  ],
  keys: [],
  planChanges: [],
  suspensionDetail: null,
  openSupportAccessId: null,
};

function seedVendor(detail: Record<string, unknown>, events: OperatorEvent[] = []) {
  return (client: QueryClient) => {
    seedMe(client);
    client.setQueryData(vendorQuery("ven_9").queryKey, { ...VENDOR, ...detail });
    client.setQueryData(operatorPlansQuery.queryKey, {
      data: [
        { id: "p1", planKey: "growth", name: "Growth", kind: "standard" },
        { id: "p2", planKey: "acme-deal", name: "Acme deal", kind: "custom" },
      ],
    });
    client.setQueryData(vendorEventsQuery("ven_9").queryKey, infinite(events));
    client.setQueryData(operatorGrantsQuery.queryKey, infinite([]));
  };
}

const sheet = () => <VendorSheet vendorId="ven_9" onClose={() => undefined} />;

test("a support access open by another operator hides the form", () => {
  const open = render(sheet, { seed: seedVendor({ openSupportAccessId: "sag_1" }) });
  assert.doesNotMatch(open, /Ask for access/);
  assert.match(open, /already has an open support access/);
  assert.match(render(sheet, { seed: seedVendor({}) }), /Ask for access/);
});

test("the reset of the second factor is not offered for an operator of the instance", () => {
  const html = render(sheet, { seed: seedVendor({}) });
  assert.equal(html.match(/Reset second factor<\/button>/g)?.length, 1);
});

test("a vendor that pays a subscription is not offered a published plan", () => {
  const paying = {
    status: "active",
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    customerUrl: "c",
    subscriptionUrl: "s",
  };
  const html = render(sheet, {
    seed: seedVendor({ plan: { planKey: "acme-deal", name: "Acme deal", kind: "custom" }, subscription: paying }),
  });
  assert.match(html, /<option value="acme-deal"/);
  assert.doesNotMatch(html, /<option value="growth"/);
  assert.match(render(sheet, { seed: seedVendor({}) }), /<option value="growth"/);
});

test("the suspension reason and the dates of the subscription are whole messages", () => {
  const html = render(sheet, {
    seed: seedVendor({
      suspensionDetail: { reason: "legal", note: null, blockInstances: false, at: "2026-10-02T00:00:00Z" },
      subscription: {
        status: "active",
        currentPeriodEnd: "2026-11-02T00:00:00Z",
        cancelAtPeriodEnd: true,
        customerUrl: "c",
        subscriptionUrl: null,
      },
    }),
  });
  assert.match(html, /Suspended for a legal reason on/);
  assert.match(html, /Ends on/);
});

test("the trail shows nested data as JSON", () => {
  const html = render(sheet, {
    seed: seedVendor({}, [
      {
        id: "e1",
        at: "2026-10-02T00:00:00Z",
        action: "billing.refund",
        actorType: "system",
        actorId: null,
        data: { detail: { a: 1 } },
      },
    ]),
  });
  assert.doesNotMatch(html, /\[object Object\]/);
  assert.match(html, /detail=\{&quot;a&quot;:1\}/);
});

const COSTS: CostConsole = {
  report: {
    generatedAt: "2026-10-01T00:00:00Z",
    assumptionsAsOf: "2026-09-01",
    referenceLicenses: 1000,
    costPerThousandCents: { compute: 100, postgres: 0, egress: 0, email: 0, tls: 0 },
    totalPerThousandCents: 100,
    scales: [
      { licenses: 1000, isMeasured: true, estimatedFrom: null },
      { licenses: 10000, isMeasured: false, estimatedFrom: 1000 },
    ],
  },
  minMultiple: 3,
  plans: [],
  real: {
    snapshots: [{ day: "2026-10-01", component: "stripe_fees", amountCents: 100, source: "invoice" }],
    centsPerThousandPerMonth: null,
    days: 30,
  },
};

test("the costs console labels the components and marks the estimated scales with a whole message", () => {
  const html = render(CostsPage, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(costConsoleQuery.queryKey, COSTS);
    },
  });
  assert.match(html, /Stripe fees/);
  assert.doesNotMatch(html, />stripe_fees</);
  assert.match(html, /10,000 \(estimated\)/);
});

test("the operator pages keep a title for a user who is not the operator", () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(["me"], { ...ME, user: { ...ME.user, isInstanceOperator: false } });
  };
  for (const Page of [CostsPage, VendorsPage]) {
    const html = render(Page, { seed });
    assert.match(html, /<h1[^>]*>/);
    assert.match(html, /Only the operator of the instance opens this page/);
  }
});
