import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { brandQuery } from "./queries.ts";
import { render } from "./testing.tsx";
import type { PublicBrand } from "./types.ts";

const { Layout } = await import("./layout.tsx");

const original = globalThis.window;

function visit(pathname: string) {
  Object.defineProperty(globalThis, "window", { value: { location: { pathname } }, configurable: true });
  return render(Layout);
}

afterEach(() => {
  Object.defineProperty(globalThis, "window", { value: original, configurable: true });
});

test("a live store of a product whose slug starts with test does not show the test band", () => {
  const html = visit("/testkit");
  assert.doesNotMatch(html, /Test mode/);
  assert.doesNotMatch(html, /data-mode="test"/);
});

test("the test store shows the test band", () => {
  const html = visit("/test/testkit");
  assert.match(html, /Test mode/);
  assert.match(html, /data-mode="test"/);
});

function brand(poweredBy: PublicBrand["poweredBy"]): PublicBrand {
  return {
    configured: true,
    name: "Acme",
    supportEmail: null,
    supportUrl: null,
    termsUrl: null,
    privacyUrl: null,
    legalName: null,
    assets: { logoLight: null, logoDark: null, favicon: null },
    texts: {},
    poweredBy,
  };
}

test("the footer shows the link of the plan and nothing when the plan has none", () => {
  Object.defineProperty(globalThis, "window", { value: { location: { pathname: "/" } }, configurable: true });
  const withLink = render(Layout, {
    seed: (client) =>
      client.setQueryData(brandQuery.queryKey, brand({ label: "Powered by Acme Cloud", url: "https://cloud.test" })),
  });
  assert.match(withLink, /href="https:\/\/cloud\.test"[^>]*>Powered by Acme Cloud/);
  const without = render(Layout, { seed: (client) => client.setQueryData(brandQuery.queryKey, brand(null)) });
  assert.doesNotMatch(without, /Powered by/);
});
