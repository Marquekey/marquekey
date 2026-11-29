import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchProductChoices } from "./product.queries.ts";
import { createProductStore } from "./product.ts";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

test("the selected product is stored per tab with its vendor and can be cleared", () => {
  const storage = memory();
  const store = createProductStore(storage);
  assert.equal(store.of("ven_1"), null);
  let notified = 0;
  store.subscribe(() => {
    notified += 1;
  });
  store.set("ven_1", "prod_1");
  store.set("ven_1", "prod_1");
  assert.deepEqual([store.of("ven_1"), notified], ["prod_1", 1]);
  store.set("ven_1", null);
  assert.deepEqual([store.of("ven_1"), storage.getItem("product")], [null, null]);
});

test("a product of another vendor is never offered after switching vendor", () => {
  const store = createProductStore(memory());
  store.set("ven_1", "prod_1");
  assert.equal(store.of("ven_2"), null);
  assert.equal(
    createProductStore(memory({ product: JSON.stringify({ vendorId: "ven_1", productId: "prod_9" }) })).of("ven_1"),
    "prod_9",
  );
  assert.equal(createProductStore(memory({ product: "garbage" })).of("ven_1"), null);
});

test("a storage that throws leaves the store working in memory", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  const store = createProductStore({ getItem: blocked, setItem: blocked, removeItem: blocked });
  store.set("ven_1", "prod_2");
  assert.equal(store.of("ven_1"), "prod_2");
});

test("the product choices follow the cursor of the products endpoint until the last page", async () => {
  const pages = new Map([
    ["/v1/products", { data: [{ id: "prod_1", name: "One", slug: "one" }], nextCursor: "c1" }],
    ["/v1/products?cursor=c1", { data: [{ id: "prod_2", name: "Two", slug: "two" }], nextCursor: null }],
  ]);
  const requested: string[] = [];
  const choices = await fetchProductChoices(async (_method, path) => {
    requested.push(path);
    return pages.get(path) as never;
  });
  assert.deepEqual(choices, [
    { id: "prod_1", name: "One" },
    { id: "prod_2", name: "Two" },
  ]);
  assert.deepEqual(requested, ["/v1/products", "/v1/products?cursor=c1"]);
});

test("a picker starts on the selected product, then on the first one", async () => {
  const { productToShow } = await import("./product-scope.ts");
  const products = [{ id: "a" }, { id: "b" }];
  assert.equal(productToShow("", "b", products), "b");
  assert.equal(productToShow("a", "b", products), "a");
  assert.equal(productToShow("", "gone", products), "a");
  assert.equal(productToShow("", null, undefined), "");
});
