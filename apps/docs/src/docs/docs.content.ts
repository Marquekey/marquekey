import type { Locale } from "@marquekey/i18n";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { fetchJson, fetchJsonOrNull, HttpStatusError } from "../infra/api.ts";
import type { SearchEntry } from "./docs.search.ts";

export const SECTION_IDS = ["quickstarts", "guides", "api", "cli", "mcp", "errors", "format"] as const;

export type SectionId = (typeof SECTION_IDS)[number];

const SLUG = /^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/;

const SearchEntrySchema: z.ZodType<SearchEntry> = z.object({
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  headings: z.array(z.string()),
  text: z.string(),
  anchor: z.string().optional(),
  method: z.string().optional(),
});

const LangSchema = z.string().min(2).max(10);

const NavSchema = z.object({
  sections: z.array(
    z.object({
      title: z.string(),
      lang: LangSchema,
      pages: z.array(z.object({ slug: z.string(), title: z.string(), lang: LangSchema })),
    }),
  ),
});

const SearchSchema = z.object({ pages: z.array(SearchEntrySchema) });

const PageSchema = z.object({
  slug: z.string(),
  lang: LangSchema,
  title: z.string(),
  description: z.string(),
  html: z.string(),
  toc: z.array(z.object({ id: z.string(), text: z.string(), depth: z.number() })),
  isStale: z.boolean().optional(),
});

export function navQuery(locale: Locale) {
  return queryOptions({
    queryKey: ["docs-nav", locale],
    queryFn: () => fetchJson(`content/${locale}/nav.json`, NavSchema),
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
}

export function searchQuery(locale: Locale) {
  return queryOptions({
    queryKey: ["docs-search", locale],
    queryFn: () => fetchJson(`content/${locale}/search.json`, SearchSchema),
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
}

const PAGE_RETRIES = 2;

export function retryPage(failureCount: number, error: Error) {
  return !(error instanceof HttpStatusError && error.status === 404) && failureCount < PAGE_RETRIES;
}

export function pageQuery(locale: Locale, slug: string) {
  return queryOptions({
    queryKey: ["docs-page", locale, slug],
    queryFn: () => (SLUG.test(slug) ? fetchJsonOrNull(`content/${locale}/${slug}.json`, PageSchema) : null),
    staleTime: Number.POSITIVE_INFINITY,
    retry: retryPage,
  });
}

export function sectionOf(slug: string): SectionId {
  const first = slug.split("/")[0];
  return SECTION_IDS.find((id) => id === first) ?? "guides";
}
