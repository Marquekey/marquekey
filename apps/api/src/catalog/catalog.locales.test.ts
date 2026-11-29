import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("catalog_locales");
const harness = useHarness("catalog_locales");
const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };

const labels = (name: string) => ({
  en: name,
  es: `${name} es`,
  "pt-BR": `${name} pt`,
  de: `${name} de`,
  hi: `${name} hi`,
  ar: `${name} ar`,
});

const catalog = {
  v: 1,
  features: [
    { code: "alpha", sellable: false, labels: labels("Alpha") },
    { code: "beta", labels: labels("Beta") },
  ],
  limits: [{ code: "seats", unit: "seats", labels: labels("Seats") }],
};

let counter = 0;
async function newProduct() {
  const response = await harness.request(owner, "POST", "/v1/products", {
    slug: `locales-${counter++}`,
    name: "Locales",
  });
  return (response.json as { id: string }).id;
}

test("a catalog with labels in six languages imports and exports back with every label", async () => {
  const path = `/v1/products/${await newProduct()}/catalog`;
  const imported = await harness.request(owner, "PUT", path, catalog);
  expect(imported.status).toBe(200);
  const exported = (await harness.request(owner, "GET", path)).json as {
    features: { code: string; labels: Record<string, string> }[];
    limits: { code: string; labels: Record<string, string> }[];
  };
  expect(exported.features.find((feature) => feature.code === "alpha")?.labels).toEqual(labels("Alpha"));
  expect(exported.limits.find((limit) => limit.code === "seats")?.labels).toEqual(labels("Seats"));
});

test("labels in a known language and in keys the server does not know are kept as they are", async () => {
  const path = `/v1/products/${await newProduct()}/catalog`;
  const mixed = { en: "Alpha", fr: "Alpha fr", "x-klingon": "Alpha tlh" };
  const imported = await harness.request(owner, "PUT", path, {
    ...catalog,
    features: [{ code: "alpha", labels: mixed }],
    limits: [{ code: "seats", unit: "seats", labels: mixed }],
  });
  expect(imported.status).toBe(200);
  const exported = (await harness.request(owner, "GET", path)).json as {
    features: { code: string; labels: Record<string, string> }[];
    limits: { code: string; labels: Record<string, string> }[];
  };
  expect(exported.features.find((feature) => feature.code === "alpha")?.labels).toEqual(mixed);
  expect(exported.limits.find((limit) => limit.code === "seats")?.labels).toEqual(mixed);
});

test("an empty or too long language key is rejected", async () => {
  const path = `/v1/products/${await newProduct()}/catalog`;
  for (const key of ["", "   ", "x".repeat(36)]) {
    const rejected = await harness.request(owner, "PUT", path, {
      ...catalog,
      features: [{ code: "alpha", labels: { en: "Alpha", [key]: "Alpha" } }],
    });
    expect(rejected.status).toBe(400);
  }
});

test("more languages than the setting allows is rejected with the limit", async () => {
  const path = `/v1/products/${await newProduct()}/catalog`;
  const labels = Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`x-lang${index}`, `Alpha ${index}`]));
  const rejected = await harness.request(owner, "PUT", path, {
    ...catalog,
    features: [{ code: "alpha", labels }],
  });
  expect(rejected.status).toBe(400);
  expect(JSON.stringify(rejected.json)).toContain("12");
});
