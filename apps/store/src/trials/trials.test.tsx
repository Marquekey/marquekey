import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { render } from "../infra/testing.tsx";
import type { StoreAccount, StoreCatalog } from "../infra/types.ts";
import { idOfHash, returnLink, takeTrialRequest } from "./trials.request.ts";

const { Page } = await import("./trials.page.tsx");
const { lookupQuery } = await import("./trials.page.tsx");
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

const ID = "trq_abcdefghijklmnopqrstuv";

test("the request id comes from the fragment and only an https or loopback return address becomes a link", () => {
  assert.equal(idOfHash(`#id=${ID}`), ID);
  assert.equal(idOfHash("#id=not-an-id"), null);
  assert.equal(idOfHash("#request=aaa.bbb.ccc"), null);
  assert.deepEqual(returnLink("https://panel.acme.test/license"), {
    href: "https://panel.acme.test/license",
    host: "panel.acme.test",
  });
  assert.equal(returnLink("http://localhost:3000/license")?.host, "localhost:3000");
  assert.equal(returnLink("http://panel.acme.test/license"), null);
  assert.equal(returnLink("javascript:alert(1)"), null);
});

function withSession(entries: [string, string][], run: () => void) {
  const store = new Map<string, string>(entries);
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
    run();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
}

test("a signed-in customer sees the host the trial returns to once the lookup answers", () => {
  withSession([["store.trialRequest.acme", ID]], () => {
    const seeded = seed({ available: true, days: 14 }, ACCOUNT);
    const html = render(Page, {
      params: { slug: "acme" },
      seed: (client) => {
        seeded(client);
        client.setQueryData(["trial-request", "acme", ID], { returnHost: "panel.acme.test", hasEmail: true });
      },
    });
    assert.match(html, /panel\.acme\.test/);
    assert.match(html, /Start trial/);
    assert.match(html, /<meta name="referrer" content="no-referrer"/);
  });
});

test("a request that the server does not know shows the request-again screen", async () => {
  await withSession([["store.trialRequest.acme", ID]], async () => {
    const seeded = seed({ available: true, days: 14 }, ACCOUNT);
    const html = render(Page, {
      params: { slug: "acme" },
      seed: (client) => {
        seeded(client);
        const query = client.getQueryCache().build(client, lookupQuery("acme", ID));
        query.setState({
          status: "error",
          error: new ApiError(404, { code: "trial_request_not_found" }),
          errorUpdateCount: 1,
          errorUpdatedAt: Date.now(),
          fetchFailureCount: 1,
        });
      },
    });
    assert.match(html, /This link is no longer valid/);
    assert.doesNotMatch(html, /Start trial</);
  });
});

test("the store does not show the name Marquekey", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ available: true, days: 14 }, ACCOUNT) });
  assert.doesNotMatch(html, /marquekey/i);
});

test("a request id kept for another product is not taken", () => {
  withSession([["store.trialRequest.other", ID]], () => {
    assert.equal(takeTrialRequest("acme"), null);
    assert.equal(takeTrialRequest("other"), ID);
  });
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

test("a lookup that the server does not know leaves the stale id out of the session", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: "trial_request_not_found", message: "gone" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  const store = new Map<string, string>([["store.trialRequest.acme", ID]]);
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
    await assert.rejects(lookupQuery("acme", ID).queryFn());
    assert.equal(store.has("store.trialRequest.acme"), false);
    assert.equal(takeTrialRequest("acme"), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
});
