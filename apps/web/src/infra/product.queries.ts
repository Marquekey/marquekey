import { queryOptions } from "@tanstack/react-query";
import { api } from "./api.ts";
import { type Page, pagePath } from "./paged.ts";

export interface ProductChoice {
  id: string;
  name: string;
}

const PRODUCT_PAGES_CEILING = 20;

type FetchPage = (method: "GET", path: string) => Promise<Page<ProductChoice>>;

export async function fetchProductChoices(fetchPage: FetchPage = api): Promise<ProductChoice[]> {
  const choices: ProductChoice[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < PRODUCT_PAGES_CEILING; pages += 1) {
    const page: Page<ProductChoice> = await fetchPage("GET", pagePath("/v1/products", cursor));
    choices.push(...page.data.map(({ id, name }) => ({ id, name })));
    if (page.nextCursor === null) {
      break;
    }
    cursor = page.nextCursor;
  }
  return choices;
}

export const productsQuery = (vendorId: string) =>
  queryOptions({
    queryKey: ["products", "choices", vendorId],
    queryFn: () => fetchProductChoices(),
    staleTime: 60_000,
    retry: false,
  });
