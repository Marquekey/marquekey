import { type CatalogTemplate, listCatalogTemplates } from "@marquekey/templates";
import type { CatalogFile } from "../catalog/catalog.import.ts";
import { cleanLabels } from "../catalog/catalog.service.ts";

export const DEFAULT_TEMPLATE = "open-core";

let cache: CatalogTemplate[] | null = null;

export function catalogTemplates(): CatalogTemplate[] {
  cache ??= listCatalogTemplates();
  return cache;
}

export function templateOf(id: string): CatalogTemplate | undefined {
  return catalogTemplates().find((template) => template.id === id);
}

export function catalogOf(template: CatalogTemplate): CatalogFile {
  return template.catalog as CatalogFile;
}

export function templateView(template: CatalogTemplate) {
  const catalog = catalogOf(template);
  return {
    id: template.id,
    names: template.names,
    descriptions: template.descriptions,
    features: catalog.features.map((feature) => ({ code: feature.code, labels: cleanLabels(feature.labels) })),
    limits: catalog.limits.map((limit) => ({
      code: limit.code,
      unit: limit.unit ?? null,
      labels: cleanLabels(limit.labels),
    })),
    hasMetadataSchema: catalog.metadataSchema !== undefined,
    suggestedPlan: template.suggestedPlan,
  };
}
