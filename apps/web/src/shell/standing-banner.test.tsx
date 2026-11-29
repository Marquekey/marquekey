import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render, seedMe } from "../infra/testing.tsx";

const { StandingBanner, daysUntil } = await import("./standing-banner.tsx");
const { BILLING_KEY } = await import("../billing/billing.queries.ts");
const { pendingSupportQuery } = await import("../support-access/support-access.queries.ts");

const BILLING = {
  hasBilling: true,
  hasCustomer: true,
  currency: "usd",
  plan: null,
  limits: { activeLicenses: 100, products: 5, users: 5, domains: 1 },
  usage: { activeLicenses: 10, products: 1, users: 1, domains: 0 },
  overLimitSince: null,
  overLimitGraceEndsAt: null,
  noticePercent: 80,
  status: "active",
  readOnlyAt: null,
  subscription: null,
  plans: [],
};

function seed(status: string, billing: object = {}, pending = 0, role: "owner" | "admin" = "owner") {
  return (client: QueryClient) => {
    seedMe(client, role);
    client.setQueryData(["auth-options"], {
      passkeysEnabled: false,
      socialProviders: [],
      credentialRules: { minLength: 12 },
      turnstileSiteKey: null,
      isCloud: true,
    });
    client.setQueryData(["cloud-vendors"], {
      data: [{ id: "ven_1", membershipId: "mem_1", name: "Acme", role, plan: "dev", status }],
    });
    client.setQueryData(BILLING_KEY, { ...BILLING, status, ...billing });
    client.setQueryData(pendingSupportQuery.queryKey, pending);
  };
}

const banner = (options: Parameters<typeof seed>) =>
  render(() => <StandingBanner vendorId="ven_1" />, { seed: seed(...options) });

test("self-hosted shows no banner", () => {
  assert.equal(
    render(() => <StandingBanner vendorId="ven_1" />, { seed: (client) => seedMe(client) }),
    "",
  );
});

test("a healthy vendor shows nothing", () => {
  assert.equal(banner(["active"]), "");
});

test("read only, restricted and suspended each say what stopped", () => {
  assert.match(banner(["read_only"]), /read-only because the payment is overdue/);
  assert.match(banner(["restricted"]), /restricted/);
  assert.match(banner(["suspended"]), /suspended/);
});

test("a vendor that is moving says so while the move lasts", () => {
  assert.match(banner(["moving"]), /Moving to self-hosted/);
  assert.doesNotMatch(banner(["active"]), /Moving to self-hosted/);
});

test("a failed payment says how many days are left before read only", () => {
  const readOnlyAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const html = banner([
    "active",
    {
      readOnlyAt,
      subscription: {
        status: "past_due",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        pastDueSince: "2026-10-01T00:00:00Z",
        lastPaymentError: null,
      },
    },
  ]);
  assert.match(html, /turns read-only in 3 days/);
});

test("exceeding the plan shows the days left of the grace period", () => {
  const graceEnd = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const html = banner([
    "active",
    {
      overLimitSince: "2026-10-01T00:00:00Z",
      overLimitGraceEndsAt: graceEnd,
      usage: { ...BILLING.usage, activeLicenses: 120 },
    },
  ]);
  assert.match(html, /stop in 5 days/);
});

test("a restricted vendor sees why it stopped and no grace days", () => {
  const html = banner([
    "restricted",
    {
      overLimitSince: "2026-10-01T00:00:00Z",
      overLimitGraceEndsAt: "2026-10-01T00:00:00Z",
      usage: { ...BILLING.usage, activeLicenses: 120 },
    },
  ]);
  assert.match(html, /This vendor is restricted/);
  assert.doesNotMatch(html, /over the plan\. New live licenses/);
  assert.doesNotMatch(html, /You use/);
});

test("reaching the notice percent warns before the limit", () => {
  const html = banner(["active", { usage: { ...BILLING.usage, activeLicenses: 85 } }]);
  assert.match(html, /You use 85% of the active licenses/);
});

test("the owner sees pending support requests and an admin does not", () => {
  assert.match(banner(["active", {}, 2]), /asked for read access to your data \(2 requests\)/);
  assert.doesNotMatch(banner(["active", {}, 2, "admin"]), /asked for read access/);
});

test("days left never go below zero", () => {
  assert.equal(daysUntil("2026-01-01T00:00:00Z", Date.parse("2026-02-01T00:00:00Z")), 0);
  assert.equal(daysUntil(null), null);
});

test("the states that last days are announced as status, not as alerts", () => {
  for (const status of ["read_only", "restricted", "suspended"]) {
    assert.match(banner([status]), /role="status"/);
    assert.doesNotMatch(banner([status]), /role="alert"/);
  }
});
