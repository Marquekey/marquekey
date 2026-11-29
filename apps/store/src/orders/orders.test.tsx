import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render } from "../infra/testing.tsx";
import type { StoreAccount, StoreCatalog, StoreOrder } from "../infra/types.ts";

const { Page } = await import("./orders.page.tsx");
const { catalogQuery, meQuery } = await import("../infra/queries.ts");

const ACCOUNT: StoreAccount = {
  id: "scu_1",
  email: "ada@example.test",
  name: "Ada",
  locale: "en",
  contacts: [{ contactId: "con_1", customerId: "cus_1", customerName: "Initech", portalRole: "manager" }],
  needsProfile: false,
};

const ORDER: StoreOrder = {
  id: "ord_1",
  kind: "subscription",
  status: "paid",
  amount: 2900,
  currency: "usd",
  licenseId: "lic_1",
  instance: null,
  createdAt: "2026-10-01T00:00:00Z",
  paidAt: "2026-10-01T00:00:00Z",
};

const CATALOG = {
  product: { slug: "acme", name: "Acme Server" },
  mode: "test",
  currency: "usd",
  models: ["plans"],
  checkoutEnabled: true,
  providerCheckoutEnabled: false,
  contactSalesEnabled: false,
  trialsEnabled: false,
  portalEnabled: true,
  instancesMax: 5,
  intervals: [],
  plans: [],
  calculator: null,
  addons: [],
  supportLevels: [],
} satisfies StoreCatalog;

function seed(order: StoreOrder, catalog: StoreCatalog = CATALOG, canCreateActivationLink = true) {
  return (client: QueryClient) => {
    client.setQueryData(catalogQuery("acme").queryKey, catalog);
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(["order", order.id], order);
    client.setQueryData(["order-license", order.licenseId], { canCreateActivationLink });
  };
}

test("a paid order offers to create the activation link of its license", () => {
  const html = render(Page, { params: { slug: "acme", orderId: "ord_1" }, seed: seed(ORDER) });
  assert.match(html, /Your license is ready/);
  assert.match(html, /Activate a machine/);
  assert.match(html, />Create activation link</);
  assert.doesNotMatch(html, /Activate this instance/);
});

test("a paid order does not offer the activation link to a contact who cannot create it", () => {
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed(ORDER, CATALOG, false),
  });
  assert.match(html, /Your license is ready/);
  assert.doesNotMatch(html, /Create activation link/);
});

test("an instance remembered for another product is not shown on this order", () => {
  const store = new Map<string, string>([["store.instance.other", "A".repeat(43)]]);
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (key: string) => store.get(key) ?? null, setItem: () => {}, removeItem: () => {} },
  });
  try {
    const html = render(Page, { params: { slug: "acme", orderId: "ord_1" }, seed: seed(ORDER) });
    assert.doesNotMatch(html, /Activate this instance/);
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
});

test("an order that came from an instance says which one and offers the same link", () => {
  const instance = "A".repeat(43);
  const store = new Map<string, string>([["store.instance.acme", instance]]);
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (key: string) => store.get(key) ?? null, setItem: () => {}, removeItem: () => {} },
  });
  try {
    const html = render(Page, { params: { slug: "acme", orderId: "ord_1" }, seed: seed(ORDER) });
    assert.match(html, /Activate this instance/);
    assert.match(html, new RegExp(instance));
    assert.match(html, />Create activation link</);
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
});

test("the buyer of an order placed from an instance is offered its link even without the right to create links", () => {
  const instance = "B".repeat(43);
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, instance }, CATALOG, false),
  });
  assert.match(html, /Activate this instance/);
  assert.match(html, new RegExp(instance));
  assert.match(html, />Create activation link</);
  const pending = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, instance, status: "pending" }, CATALOG, false),
  });
  assert.doesNotMatch(pending, /Create activation link/);
  const closed = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, instance }, { ...CATALOG, portalEnabled: false }, false),
  });
  assert.doesNotMatch(closed, /Create activation link/);
});

test("an order without a license and an unpaid order offer no activation link", () => {
  const without = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, licenseId: null }),
  });
  assert.doesNotMatch(without, /Create activation link/);
  const pending = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, status: "pending" }),
  });
  assert.doesNotMatch(pending, /Create activation link/);
});

test("a paid reseller order points to the next steps, not to a license key", () => {
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, kind: "reseller", licenseId: null }),
  });
  assert.match(html, /You can resell this product/);
  assert.doesNotMatch(html, /license key/);
  assert.doesNotMatch(html, /Your license is ready/);
  assert.doesNotMatch(html, /Go to My licenses/);
});

test("a paid reseller order links to the resale page of the portal", async () => {
  const { linksQuery } = await import("../infra/queries.ts");
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: (client) => {
      seed({ ...ORDER, kind: "reseller", licenseId: null })(client);
      client.setQueryData(linksQuery("acme").queryKey, {
        storeUrl: null,
        portalUrl: "https://portal.acme.example/acme",
        salesContactUrl: null,
        supportUrl: null,
      });
    },
  });
  assert.match(html, /href="https:\/\/portal\.acme\.example\/resellers"/);
  assert.match(html, /Go to your resale page/);
});

test("a paid order offers no activation link while the portal is off", () => {
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed(ORDER, { ...CATALOG, portalEnabled: false }),
  });
  assert.match(html, /Your license is ready/);
  assert.doesNotMatch(html, /Create activation link/);
});

test("the instance of an order is forgotten once its activation link exists", async () => {
  const { readInstance, rememberInstance } = await import("../infra/return-to.ts");
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
  try {
    rememberInstance("acme", "A".repeat(43));
    assert.equal(readInstance("acme"), "A".repeat(43));
    rememberInstance("acme", null);
    assert.equal(readInstance("acme"), null);
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
});

test("every state of an order has one h1, also a state the page does not know", () => {
  for (const status of ["pending", "paid", "mismatch", "expired", "failed", "refunded", "canceled"]) {
    const html = render(Page, { params: { slug: "acme", orderId: "ord_1" }, seed: seed({ ...ORDER, status }) });
    assert.equal(html.match(/<h1[ >]/g)?.length, 1, status);
  }
});

test("a refunded order says so and does not claim nothing was charged", () => {
  const html = render(Page, {
    params: { slug: "acme", orderId: "ord_1" },
    seed: seed({ ...ORDER, status: "refunded" }),
  });
  assert.match(html, /Your payment was refunded/);
  assert.doesNotMatch(html, /Nothing was charged/);
});
