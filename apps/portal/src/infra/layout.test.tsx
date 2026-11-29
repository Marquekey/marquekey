import assert from "node:assert/strict";
import { test } from "node:test";
import { brandQuery } from "./queries.ts";
import { render } from "./testing.tsx";
import type { PublicBrand } from "./types.ts";

const { Layout } = await import("./layout.tsx");

function brand(poweredBy: PublicBrand["poweredBy"]): PublicBrand {
  return {
    configured: true,
    name: "Acme",
    supportEmail: null,
    supportUrl: null,
    assets: { logoLight: null, logoDark: null, favicon: null },
    texts: {},
    poweredBy,
  };
}

test("the footer shows the link of the plan and nothing when the plan has none", () => {
  const withLink = render(Layout, {
    seed: (client) =>
      client.setQueryData(
        brandQuery(null).queryKey,
        brand({ label: "Powered by Acme Cloud", url: "https://cloud.test" }),
      ),
  });
  assert.match(withLink, /href="https:\/\/cloud\.test"[^>]*>Powered by Acme Cloud/);
  const without = render(Layout, { seed: (client) => client.setQueryData(brandQuery(null).queryKey, brand(null)) });
  assert.doesNotMatch(without, /Powered by/);
});
