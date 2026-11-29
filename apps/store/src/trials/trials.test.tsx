import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";
import type { StoreAccount, StoreCatalog } from "../infra/types.ts";
import { requestOfHash, returnLink, returnUrlOf, takeTrialRequest } from "./trials.request.ts";

const { Page } = await import("./trials.page.tsx");
const { catalogQuery, meQuery } = await import("../infra/queries.ts");

const CATALOG = {
  product: { slug: "acme", name: "Acme Server" },
  contactSalesEnabled: true,
  trialsEnabled: true,
} as unknown as StoreCatalog;

const ACCOUNT: StoreAccount = {
  id: "scu_1",
  email: "ada@example.test",
  name: "Ada",
  locale: "en",
  contacts: [
    { contactId: "con_1", customerId: "cus_1", customerName: "Initech", portalRole: "manager" },
    { contactId: "con_2", customerId: "cus_2", customerName: "Hooli", portalRole: "manager" },
  ],
  needsProfile: false,
};

function seed(offer: { available: boolean; days: number | null }, account: StoreAccount | null) {
  return (client: import("@tanstack/react-query").QueryClient) => {
    client.setQueryData(catalogQuery("acme").queryKey, CATALOG);
    client.setQueryData(["trial-offer", "acme"], offer);
    client.setQueryData(meQuery.queryKey, account);
  };
}

function tokenWith(claims: Record<string, unknown>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ typ: "trial-request+jwt" })}.${part(claims)}.c2ln`;
}

test("a signed-out visitor sees the length of the trial and signs in to start it", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 14 }, null) });
  assert.match(html, /Try Acme Server for 14 days/);
  assert.match(html, /Sign in to start the trial/);
  assert.doesNotMatch(html, /Start trial</);
});

test("a signed-in customer with two companies chooses which one gets the trial", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 14 }, ACCOUNT) });
  assert.match(html, /Start trial/);
  assert.match(html, /<option value="cus_2">Hooli<\/option>/);
  assert.match(html, /ada@example.test/);
});

test("a viewer of two companies gets a new company by default and learns why the others are not listed", () => {
  const viewer: StoreAccount = {
    ...ACCOUNT,
    contacts: ACCOUNT.contacts.map((contact) => ({ ...contact, portalRole: "viewer" as const })),
  };
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 14 }, viewer) });
  assert.match(html, /<option value="new" selected="">New company<\/option>/);
  assert.doesNotMatch(html, /<option value="cus_1"/);
  assert.match(html, /Only the companies you manage are listed/);
  assert.match(html, /Company name/);
  assert.match(html, /<button[^>]*\sdisabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Start trial/);
});

test("a product without trials shows the closed page", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: false, days: null }, ACCOUNT) });
  assert.match(html, /Trials are not available/);
  assert.doesNotMatch(html, /Start trial/);
});

test("the request comes from the fragment and only an https or loopback return address becomes a link", () => {
  const token = tokenWith({ returnUrl: "https://panel.acme.test/license" });
  assert.equal(requestOfHash(`#request=${token}`), token);
  assert.equal(requestOfHash("#request=not a token"), null);
  assert.equal(returnUrlOf(token), "https://panel.acme.test/license");
  assert.deepEqual(returnLink(returnUrlOf(token)), {
    href: "https://panel.acme.test/license",
    host: "panel.acme.test",
  });
  assert.equal(returnLink("http://localhost:3000/license")?.host, "localhost:3000");
  assert.equal(returnLink("http://panel.acme.test/license"), null);
  assert.equal(returnLink("javascript:alert(1)"), null);
});

test("the store does not show the name Marquekey", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 14 }, ACCOUNT) });
  assert.doesNotMatch(html, /marquekey/i);
});

test("a trial request kept for another product is not taken", () => {
  const jws = "aaa.bbb.ccc";
  const store = new Map<string, string>([["store.trialRequest.other", jws]]);
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (key: string) => store.get(key) ?? null, setItem: () => {}, removeItem: () => {} },
  });
  try {
    assert.equal(takeTrialRequest("acme"), null);
    assert.equal(takeTrialRequest("other"), jws);
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
});

test("the trial length reads in the singular for one day", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 1 }, null) });
  assert.match(html, /Try Acme Server for 1 day</);
  assert.doesNotMatch(html, /1 days/);
});

test("the closed page of the trial is the h1 of the page", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: false, days: null }, ACCOUNT) });
  assert.match(html, /<h1[^>]*>Trials are not available<\/h1>/);
});
