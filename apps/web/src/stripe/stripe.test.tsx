import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./stripe.page.tsx");
const { connectionsQuery } = await import("./stripe.queries.ts");
const { productsQuery } = await import("../infra/product.queries.ts");

const connection = {
  id: "stc_1",
  mode: "test",
  kind: "api_key" as const,
  accountId: "acct_123456",
  livemode: false,
  status: "revoked" as const,
  lastError: "Stripe rejected the key",
  hasWebhookEndpoint: true,
  productIds: [],
  connectedAt: "2026-10-01T00:00:00Z",
  disconnectedAt: null,
};

test("each Stripe account shows its method, its status and why it stopped working", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
      client.setQueryData(connectionsQuery("test").queryKey, infinite([{ ...connection, productIds: ["prod_1"] }]));
    },
  });
  assert.match(html, /acct_123456/);
  assert.match(html, /Restricted key/);
  assert.match(html, /Access revoked/);
  assert.match(html, /Stripe rejected the key/);
  assert.match(html, /Acme Server/);
  assert.doesNotMatch(html, /rk_test_[A-Za-z0-9]{8}/);
});

test("without accounts the page invites to connect one", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(connectionsQuery("test").queryKey, infinite([]));
    },
  });
  assert.match(html, /No Stripe account in this mode/);
  assert.match(html, /Connect with Stripe/);
});

test("the callback error shows the generic text for anything but the known cancel code", async () => {
  const { callbackError } = await import("./stripe.page.tsx");
  assert.equal(callbackError("access_denied"), "access_denied");
  assert.equal(callbackError("Call us"), "failed");
  assert.equal(callbackError(null), null);
});

test("a key that starts with sk_ leaves a notice for its account and a restricted key clears it", async () => {
  const { secretKeyAccountOf } = await import("./stripe.page.tsx");
  const saved = { ...connection, status: "active" as const, lastError: null };
  assert.equal(secretKeyAccountOf({ connection: saved, warnings: ["secret_key"] }), "acct_123456");
  assert.equal(secretKeyAccountOf({ connection: saved, warnings: [] }), null);
  assert.equal(secretKeyAccountOf({ connection: null }), null);
});

test("a reseller admin connects its own Stripe with a key; its viewer only reads", async () => {
  const { seedVendorMe, RULES } = await import("../infra/testing.tsx");
  const { canOpen } = await import("../infra/nav.ts");
  const { subjectOf } = await import("../infra/can.ts");
  const admin = render(Page, {
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      client.setQueryData(connectionsQuery("test").queryKey, infinite([{ ...connection, status: "active" }]));
    },
  });
  assert.match(admin, /Connect with a key/);
  assert.doesNotMatch(admin, /Connect with Stripe/);
  const viewer = render(Page, {
    seed: (client) => {
      seedVendorMe(client, { role: "viewer", resellerId: "rsl_1" });
      client.setQueryData(connectionsQuery("test").queryKey, infinite([{ ...connection, status: "active" }]));
    },
  });
  assert.match(viewer, /acct_123456/);
  assert.doesNotMatch(viewer, /Connect with/);
  assert.doesNotMatch(viewer, /Actions for acct_123456/);
  const rules = new Map(RULES.map((rule) => [rule.operationId, rule]));
  const page = { permission: "stripe:manage" as const, operation: "stripeConnections.list" };
  for (const role of ["admin", "sales", "support", "viewer"] as const) {
    const subject = subjectOf({ role, resellerId: "rsl_1" });
    assert.equal(canOpen(page, { subject, mode: "test", productId: null, rules }), true, role);
  }
  const vendorAdmin = subjectOf({ role: "admin", resellerId: null });
  assert.equal(canOpen(page, { subject: vendorAdmin, mode: "test", productId: null, rules }), false);
});
