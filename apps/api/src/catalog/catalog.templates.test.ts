import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { LOCALES } from "@marquekey/i18n";
import { listCatalogTemplates } from "@marquekey/templates";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import type { CatalogFile } from "./catalog.import.ts";

const random = seededRandom("catalog_templates");
const harness = useHarness("catalog_templates");
const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
const templates = listCatalogTemplates().map((template) => ({ template, file: template.catalog as CatalogFile }));

let counter = 0;
async function newProduct() {
  const response = await harness.request(owner, "POST", "/v1/products", {
    slug: `template-${counter++}`,
    name: "Template product",
  });
  return (response.json as { id: string }).id;
}

test("every template has labels in every locale and its suggested plan names its own items", () => {
  const locales = LOCALES.map((locale) => locale.code).sort();
  for (const { template, file } of templates) {
    for (const item of [...file.features, ...file.limits]) {
      expect(Object.keys(item.labels ?? {}).sort()).toEqual(locales);
    }
    const features = new Set(file.features.map((feature) => feature.code));
    const limits = new Set(file.limits.map((limit) => limit.code));
    expect(template.suggestedPlan.features.every((code) => features.has(code))).toBe(true);
    expect(Object.keys(template.suggestedPlan.limits).every((code) => limits.has(code))).toBe(true);
  }
});

for (const { template, file } of templates) {
  test(`the ${template.id} template imports through PUT /v1/products/{id}/catalog and exports back`, async () => {
    const productId = await newProduct();
    const path = `/v1/products/${productId}/catalog`;
    const imported = await harness.request(owner, "PUT", path, file);
    expect(imported.status).toBe(200);
    const result = imported.json as { features: { created: number }; limits: { created: number } };
    expect(result.features.created).toBe(file.features.length);
    expect(result.limits.created).toBe(file.limits.length);

    const exported = (await harness.request(owner, "GET", path)).json as {
      features: { code: string }[];
      limits: { code: string }[];
      metadataSchema: unknown;
    };
    expect(exported.features.map((feature) => feature.code).sort()).toEqual(
      file.features.map((feature) => feature.code).sort(),
    );
    expect(exported.limits.map((limit) => limit.code).sort()).toEqual(file.limits.map((limit) => limit.code).sort());
    expect(exported.metadataSchema !== null).toBe(file.metadataSchema !== undefined);

    const again = await harness.request(owner, "PUT", path, file);
    expect((again.json as { features: { created: number } }).features.created).toBe(0);
  });
}

test("a template adds to a catalog that already has items and never archives", async () => {
  const productId = await newProduct();
  const path = `/v1/products/${productId}/catalog`;
  const [first, second] = templates.filter(({ file }) => file.features.length > 0);
  await harness.request(owner, "PUT", path, first?.file);
  await harness.request(owner, "PUT", path, second?.file);
  const exported = (await harness.request(owner, "GET", path)).json as { features: { archived: boolean }[] };
  expect(exported.features).toHaveLength((first?.file.features.length ?? 0) + (second?.file.features.length ?? 0));
  expect(exported.features.every((feature) => !feature.archived)).toBe(true);
});
