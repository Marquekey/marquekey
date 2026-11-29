import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../../infra/testing.tsx";

const { GrantDialog } = await import("./roles.page.tsx");
const { DestinationDialog } = await import("../siem/siem.page.tsx");
const { productsQuery } = await import("../../infra/product.queries.ts");

const PRODUCTS = Array.from({ length: 60 }, (_, index) => ({ id: `prod_${index}`, name: `Product ${index}` }));

test("granting access lists every product, past the first page", () => {
  const html = render(() => <GrantDialog open onClose={() => undefined} roles={[]} />, {
    seed: (client) => client.setQueryData(productsQuery("ven_1").queryKey, PRODUCTS),
  });
  assert.match(html, /<option value="prod_0">Product 0<\/option>/);
  assert.match(html, /<option value="prod_59">Product 59<\/option>/);
});

test("a SIEM destination lists every product, past the first page", () => {
  const html = render(() => <DestinationDialog destination={null} open onClose={() => undefined} />, {
    seed: (client) => client.setQueryData(productsQuery("ven_1").queryKey, PRODUCTS),
  });
  assert.match(html, /Product 0/);
  assert.match(html, /Product 59/);
});
