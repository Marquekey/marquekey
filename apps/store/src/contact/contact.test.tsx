import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";
import type { StoreCatalog } from "../infra/types.ts";

const { Page } = await import("./contact.page.tsx");
const { catalogQuery } = await import("../infra/queries.ts");

const CATALOG = {
  product: { slug: "acme", name: "Acme Server" },
  contactSalesEnabled: true,
  plans: [
    { slug: "starter", name: "Starter" },
    { slug: "business", name: "Business" },
  ],
} as unknown as StoreCatalog;

function seed(catalog: StoreCatalog) {
  return (client: import("@tanstack/react-query").QueryClient) => {
    client.setQueryData(catalogQuery("acme").queryKey, catalog);
  };
}

test("the form asks for name, email, company, plan and message and carries a hidden honeypot", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.match(html, /Your name/);
  assert.match(html, /Work email/);
  assert.match(html, /Company \(optional\)/);
  assert.match(html, /Message \(optional\)/);
  assert.match(html, /<option value="business">Business<\/option>/);
  assert.match(html, /<input[^>]*name="website"[^>]*>/);
  assert.match(html, /<input[^>]*tabindex="-1"[^>]*>/);
  assert.match(html, /aria-hidden="true"/);
});

test("the form still opens when the catalog is not available", () => {
  const html = render(Page, { params: { slug: "acme" } });
  assert.match(html, /Your name/);
  assert.doesNotMatch(html, /<option value="business"/);
});

test("a vendor that turned contact sales off shows the closed page", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ ...CATALOG, contactSalesEnabled: false }) });
  assert.match(html, /Contact sales is not available/);
  assert.doesNotMatch(html, /Your name/);
});

test("the store does not show the name Marquekey", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed(CATALOG) });
  assert.doesNotMatch(html, /marquekey/i);
});

test("the closed page of contact sales is the h1 of the page", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seed({ ...CATALOG, contactSalesEnabled: false }) });
  assert.match(html, /<h1[^>]*>Contact sales is not available<\/h1>/);
});
