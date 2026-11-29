import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render } from "../infra/testing.tsx";
import type { Product } from "./products.queries.ts";

const { Page: ProductsPage } = await import("./products.page.tsx");
const { Page: ProductPage } = await import("./products.detail.page.tsx");
const { goLiveChecklistQuery, productListQuery, productQuery } = await import("./products.queries.ts");

const PRODUCT: Product = {
  id: "prod_1",
  slug: "acme-server",
  name: "Acme Server",
  defaultLocale: "en",
  srcUrl: null,
  hostnameReporting: true,
  labelsReporting: false,
  customerNameInDocument: false,
  saleMode: "hybrid",
  modes: [
    { mode: "test", trustMode: "simple", hasRoot: true, wentLiveAt: null },
    { mode: "live", trustMode: "simple", hasRoot: false, wentLiveAt: null },
  ],
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

test("the product list shows each product with its live state", () => {
  const html = render(ProductsPage, {
    seed: (client) => client.setQueryData(productListQuery(false).queryKey, infinite([PRODUCT])),
  });
  assert.match(html, /Acme Server/);
  assert.match(html, /acme-server/);
  assert.match(html, /Test only/);
  assert.match(html, /href="\/products\/prod_1"/);
});

test("the product list invites to create the first product", () => {
  const html = render(ProductsPage, {
    seed: (client) => client.setQueryData(productListQuery(false).queryKey, infinite([])),
  });
  assert.match(html, /No products yet/);
});

test("the product page shows details and the go live card", () => {
  const html = render(ProductPage, {
    params: { id: "prod_1" },
    seed: (client) => client.setQueryData(productQuery("prod_1").queryKey, PRODUCT),
  });
  assert.match(html, /Acme Server/);
  assert.match(html, /Go live/);
  assert.match(html, /role="tablist"/);
});

test("the go live card links the sale channel and the snippet reminder", () => {
  const html = render(ProductPage, {
    params: { id: "prod_1" },
    seed: (client) => {
      client.setQueryData(productQuery("prod_1").queryKey, PRODUCT);
      client.setQueryData(goLiveChecklistQuery("prod_1").queryKey, {
        productId: "prod_1",
        ready: false,
        items: [
          { id: "sale_channel", label: "The store or assisted sales are on in live mode", required: true, done: false },
          {
            id: "snippet_live",
            label: "The snippet in your app uses the live public key",
            required: false,
            done: false,
          },
        ],
      });
    },
  });
  assert.match(html, /href="\/sales"/);
  assert.match(html, /href="\/developers\/add-to-your-app"/);
  assert.match(html, /Recommended/);
});

test("a developer reads the public keys and the trust mode of each mode from the product", async () => {
  const { PublicKeys } = await import("./products.keys.tsx");
  const { publicKeysQuery } = await import("./products.queries.ts");
  const { seedMe } = await import("../infra/testing.tsx");
  const html = render(
    () => (
      <PublicKeys
        product={{ ...PRODUCT, modes: [PRODUCT.modes[0], { ...PRODUCT.modes[1], trustMode: "chain" }] } as Product}
      />
    ),
    {
      seed: (client) => {
        seedMe(client, "developer");
        client.setQueryData(publicKeysQuery("prod_1").queryKey, {
          productId: "prod_1",
          test: { publicKey: "TESTKEY", kid: "kid_1", status: "active" },
          live: null,
        });
      },
    },
  );
  assert.match(html, /Copy the test public key/);
  assert.match(html, /TESTKEY/);
  assert.match(html, /This mode has no root key yet/);
  assert.match(html, /Simple/);
  assert.match(html, /Chain of trust/);
});

test("importing with archive asks for confirmation first", async () => {
  const { PruneImportDialog } = await import("./products.catalog.tsx");
  const html = render(() => (
    <PruneImportDialog
      catalog={{ features: [] }}
      importFile={{ error: null, isPending: false, mutate: () => {} }}
      onClose={() => {}}
    />
  ));
  assert.match(html, /Import and archive what is not in the file\?/);
  assert.match(html, /bg-destructive[^>]*>Import and archive/);
});
