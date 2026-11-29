import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render } from "../infra/testing.tsx";
import type { StoreAccount } from "../infra/types.ts";

const { Page } = await import("./licenses.page.tsx");
const { meQuery } = await import("../infra/queries.ts");

const SUBSCRIPTION = {
  status: "active",
  currentPeriodEnd: "2026-12-01T00:00:00.000Z",
  cancelAtPeriodEnd: false,
  lastPaymentError: null,
  lastPaymentFailedAt: null,
};

const LICENSE = {
  id: "lic_1",
  product: { id: "prd_1", slug: "acme", name: "Acme Server" },
  customer: { id: "cus_1", name: "Acme Inc" },
  planName: "Pro",
  storePlanId: "spl_1",
  term: "subscription",
  status: "active",
  keyPrefix: "mk_lic_test_AbCd",
  maxActivations: 3,
  scheduledMaxActivations: null,
  paidThroughAt: "2026-12-01T00:00:00.000Z",
  contractEndsAt: "2026-12-04T00:00:00.000Z",
  channel: "store",
  interval: "P1M",
  priceAmount: 14_700,
  currency: "usd",
  supportLevel: "community",
  supportAmount: 0,
  addons: {},
  subscription: SUBSCRIPTION,
  supportSubscription: null,
  scheduledChange: null,
  isManager: true,
  canChange: true,
  canAddSupport: false,
  canExtend: false,
  canManageBilling: true,
};

function seed(licenses: unknown[], invoices: unknown[] = [], nextCursor: string | null = null) {
  return (client: QueryClient) => {
    const account: StoreAccount = {
      id: "scu_1",
      email: "ada@example.test",
      name: "Ada",
      locale: "en",
      contacts: [],
      needsProfile: false,
    };
    client.setQueryData(meQuery.queryKey, account);
    client.setQueryData(["licenses"], { pages: [{ data: licenses, nextCursor }], pageParams: [""] });
    client.setQueryData(["invoices"], { data: invoices });
  };
}

test("a subscription shows its renewal, its key prefix and both actions for a manager", () => {
  const html = render(Page, {
    seed: seed(
      [LICENSE],
      [
        {
          id: "in_1",
          number: "INV-0001",
          status: "paid",
          amount: 14_700,
          currency: "usd",
          createdAt: "2026-11-01T00:00:00.000Z",
          hostedUrl: "https://invoice.stripe.test/in_1",
          pdfUrl: null,
        },
      ],
    ),
  });
  assert.match(html, /Acme Server/);
  assert.match(html, /Renews on/);
  assert.match(html, /mk_lic_test_AbCd/);
  assert.match(html, /3 instances/);
  assert.match(html, /Rotate and email a new key/);
  assert.doesNotMatch(html, /Show more/);
  assert.match(html, /Manage billing/);
  assert.match(html, /INV-0001/);
  assert.match(html, /\$147\.00/);
});

test("a viewer sees the license without actions and a failed payment is shown", () => {
  const html = render(Page, {
    seed: seed([
      {
        ...LICENSE,
        isManager: false,
        canManageBilling: false,
        subscription: { ...SUBSCRIPTION, cancelAtPeriodEnd: true, lastPaymentError: "Your card was declined." },
      },
    ]),
  });
  assert.match(html, /Ends on/);
  assert.match(html, /Your card was declined\./);
  assert.doesNotMatch(html, /Send to my email/);
  assert.doesNotMatch(html, /Manage billing/);
});

test("a perpetual license says so and a suspended one is marked", () => {
  const html = render(Page, {
    seed: seed([{ ...LICENSE, term: "perpetual", status: "suspended", subscription: null, canManageBilling: false }]),
  });
  assert.match(html, /Perpetual license/);
  assert.match(html, /Suspended/);
});

test("an expired license shows Expired and its date, not Active", () => {
  const html = render(Page, {
    seed: seed([{ ...LICENSE, subscription: null, contractEndsAt: "2020-01-01T00:00:00.000Z" }]),
  });
  assert.match(html, /Expired/);
  assert.match(html, /Expired on/);
  assert.doesNotMatch(html, /Valid until/);
});

test("a next page of licenses offers Show more", () => {
  const html = render(Page, { seed: seed([LICENSE], [], "cursor_2") });
  assert.match(html, /Show more/);
});

test("one instance is not pluralised", () => {
  const html = render(Page, { seed: seed([{ ...LICENSE, maxActivations: 1 }]) });
  assert.match(html, /1 instance(?!s)/);
});

test("an invoice link that is not https is not linked", () => {
  const html = render(Page, {
    seed: seed(
      [LICENSE],
      [
        {
          id: "in_2",
          number: "INV-0002",
          status: "paid",
          amount: 100,
          currency: "usd",
          createdAt: "2026-11-01T00:00:00.000Z",
          hostedUrl: "javascript:alert(1)",
          pdfUrl: null,
        },
      ],
    ),
  });
  assert.doesNotMatch(html, /javascript:/);
});

test("without a session the page goes to the sign-in and leaves the session storage alone while rendering", () => {
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      setItem: (key: string, value: string) => saved.set(key, value),
      getItem: () => null,
      removeItem: () => {},
    },
    configurable: true,
    writable: true,
  });
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(meQuery.queryKey, null);
    },
  });
  assert.match(html, /data-navigate="\/sign-in"/);
  assert.equal(saved.size, 0);
});
