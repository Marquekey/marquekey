import assert from "node:assert/strict";
import { test } from "node:test";
import type { Role } from "../infra/session.ts";
import { infinite, render, seedMe, seedVendorMe } from "../infra/testing.tsx";
import type { Subscription } from "../subscriptions/subscriptions.queries.ts";
import type { Order } from "./orders.queries.ts";

const { Page } = await import("./orders.page.tsx");
const { ordersQuery } = await import("./orders.queries.ts");
const { Page: SubscriptionsPage } = await import("../subscriptions/subscriptions.page.tsx");
const { subscriptionsQuery } = await import("../subscriptions/subscriptions.queries.ts");
const { Page: TrialsPage } = await import("../trials/trials.page.tsx");
const { trialsQuery } = await import("../trials/trials.queries.ts");
const { productStore } = await import("../infra/product.ts");

const order: Order = {
  id: "ord_1",
  productId: "prod_1",
  kind: "subscription",
  status: "mismatch",
  mismatchReason: "plan_archived",
  isRetryable: true,
  customerId: "cus_1",
  licenseId: null,
  amount: 9900,
  currency: "usd",
  paidAt: "2026-10-01T00:00:00Z",
  createdAt: "2026-10-01T00:00:00Z",
};

const subscription: Subscription = {
  id: "sub_1",
  productId: "prod_1",
  licenseId: "lic_1",
  kind: "license",
  status: "past_due",
  currentPeriodEnd: "2026-11-01T00:00:00Z",
  cancelAtPeriodEnd: false,
  lastPaymentError: "Card declined",
  lastPaymentFailedAt: "2026-10-20T00:00:00Z",
  syncedAt: null,
  isSynced: false,
  createdAt: "2026-09-01T00:00:00Z",
};

const trial = {
  id: "trl_1",
  productId: "prod_1",
  licenseId: "lic_2",
  customerId: "cus_1",
  source: "store",
  instance: null,
  endsAt: "2026-11-01T00:00:00Z",
  selfExtendedAt: null,
  salesExtendedSeconds: 0,
  convertedAt: null,
  endedAt: null,
  createdAt: "2026-10-18T00:00:00Z",
};

productStore.set("ven_1", null);

test("an order that needs attention shows why and offers Retry to owner, admin and developer in test", () => {
  for (const role of ["owner", "admin", "developer"] as const) {
    const html = render(Page, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(ordersQuery(null, "").queryKey, infinite([order]));
      },
    });
    assert.match(html, /Needs attention/, role);
    assert.match(html, /The plan was archived after the order was placed\./, role);
    assert.match(html, />Retry</, role);
  }
});

test("read-only roles see the orders without Retry", () => {
  for (const role of ["sales", "support", "viewer"] as const) {
    const html = render(Page, {
      seed: (client) => {
        seedMe(client, role);
        client.setQueryData(ordersQuery(null, "").queryKey, infinite([order]));
      },
    });
    assert.match(html, /Needs attention/, role);
    assert.doesNotMatch(html, />Retry</, role);
  }
});

test("a subscription that is not synced is marked and offers Sync now to the roles that manage the store", () => {
  const seedAs = (role: Role) => (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client, role);
    client.setQueryData(subscriptionsQuery(null, "").queryKey, infinite([subscription]));
  };
  const owner = render(SubscriptionsPage, { seed: seedAs("owner") });
  assert.match(owner, /Not synced/);
  assert.match(owner, /Past due/);
  assert.match(owner, /Card declined/);
  assert.match(owner, />Sync now</);
  const viewer = render(SubscriptionsPage, { seed: seedAs("viewer") });
  assert.match(viewer, /Not synced/);
  assert.doesNotMatch(viewer, />Sync now</);
});

test("trials offer Extend and Convert to sales and above, and only the list to the rest", () => {
  const seedAs = (role: Role) => (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client, role);
    client.setQueryData(trialsQuery(null).queryKey, infinite([trial]));
  };
  for (const role of ["owner", "admin", "sales"] as const) {
    const html = render(TrialsPage, { seed: seedAs(role) });
    assert.match(html, />Extend</, role);
    assert.match(html, />Convert</, role);
  }
  for (const role of ["support", "viewer"] as const) {
    const html = render(TrialsPage, { seed: seedAs(role) });
    assert.match(html, /Active/, role);
    assert.doesNotMatch(html, />Extend</, role);
  }
});

test("an order links its customer only when the grants of the member can read that customer", () => {
  const grants = [{ productId: "prod_1", levels: { "store:manage": "read", "customers:manage": "read" } as const }];
  const ofOrders = (orders: Order[], vendor: Parameters<typeof seedVendorMe>[1]) =>
    render(Page, {
      seed: (client) => {
        seedVendorMe(client, vendor);
        client.setQueryData(ordersQuery(null, "").queryKey, infinite(orders));
      },
    });
  assert.match(ofOrders([order], { role: "owner" }), /href="[^"]*\/customers\/cus_1"/);
  assert.doesNotMatch(ofOrders([order], { role: "none", grants }), /\/customers\/cus_1/);
  assert.match(ofOrders([{ ...order, licenseId: "lic_1" }], { role: "none", grants }), /\/customers\/cus_1/);
  assert.doesNotMatch(
    ofOrders([{ ...order, licenseId: "lic_1" }], {
      role: "none",
      grants: [{ ...grants[0], levels: { "store:manage": "read" } }] as never,
    }),
    /\/customers\/cus_1/,
  );
});
