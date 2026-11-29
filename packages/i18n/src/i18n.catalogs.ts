import type { Messages } from "@lingui/core";

type CatalogModule = { messages: Messages };

export type CatalogLoaders = Record<string, () => Promise<CatalogModule>>;

export type BrowserCatalog = "ui" | "store" | "portal" | "docs";

export async function loadCatalog(loaders: CatalogLoaders, catalog: BrowserCatalog, locale: string): Promise<Messages> {
  const suffix = `/${locale}/${catalog}.mjs`;
  const key = Object.keys(loaders).find((path) => path.endsWith(suffix));
  const load = key ? loaders[key] : undefined;
  if (!load) {
    throw new Error(`no ${catalog} catalog for ${locale}`);
  }
  return (await load()).messages;
}
