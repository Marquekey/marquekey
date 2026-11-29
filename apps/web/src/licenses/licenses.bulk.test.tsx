import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { BulkDialog } = await import("./licenses.bulk.tsx");
const { NO_FILTERS } = await import("./licenses.queries.ts");
const { featuresQuery, limitsQuery } = await import("../products/products.queries.ts");

test("the bulk dialog describes the selection and offers the features of the catalog", () => {
  const html = render(
    () => (
      <BulkDialog
        open
        productId="prod_1"
        filters={NO_FILTERS}
        selectedIds={["lic_1", "lic_2"]}
        onClose={() => undefined}
        onApplied={() => undefined}
      />
    ),
    {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(
          featuresQuery("prod_1").queryKey,
          infinite([{ id: "f1", code: "reports", labels: {}, sellable: true, archivedAt: null }]),
        );
        client.setQueryData(limitsQuery("prod_1").queryKey, infinite([]));
      },
    },
  );
  assert.match(html, /2 selected licenses/);
  assert.match(html, /Check what would change/);
});

test("a search filter without checked licenses is explained and cannot be previewed", () => {
  const html = render(
    () => (
      <BulkDialog
        open
        productId="prod_1"
        filters={{ ...NO_FILTERS, q: "acme" }}
        selectedIds={[]}
        onClose={() => undefined}
        onApplied={() => undefined}
      />
    ),
    {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(featuresQuery("prod_1").queryKey, infinite([]));
        client.setQueryData(limitsQuery("prod_1").queryKey, infinite([]));
      },
    },
  );
  assert.match(html, /cannot select licenses for a bulk change/);
});
