import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { TestDataPanel } = await import("./test-data.panel.tsx");
const { productListQuery } = await import("../products/products.queries.ts");

test("the panel offers to delete test data for all products or one", () => {
  const html = render(TestDataPanel, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        productListQuery(false).queryKey,
        infinite([
          {
            id: "prod_1",
            slug: "acme-server",
            name: "Acme Server",
            defaultLocale: "en",
            srcUrl: null,
            hostnameReporting: false,
            labelsReporting: false,
            customerNameInDocument: false,
            saleMode: "hybrid",
            modes: [],
            archivedAt: null,
            createdAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
          },
        ]),
      );
    },
  });
  assert.match(html, /Delete test data/);
  assert.match(html, /Test data of all products/);
  assert.match(html, /Acme Server/);
  assert.match(html, /Environments and live data are never touched/);
});
