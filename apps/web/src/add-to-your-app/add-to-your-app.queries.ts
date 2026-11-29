import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { withQuery } from "../infra/product-scope.ts";

export const SNIPPET_LANGUAGES = ["typescript", "go"] as const;
export type SnippetLanguage = (typeof SNIPPET_LANGUAGES)[number];

const SNIPPET_KINDS = ["server", "cli", "desktop", "react"] as const;
export type SnippetKind = (typeof SNIPPET_KINDS)[number];

export interface Snippet {
  mode: "test" | "live";
  language: SnippetLanguage;
  kind: SnippetKind;
  code: string;
  server: string;
  publicKeys: { test: string | null; live: string | null };
}

export interface TestLicense {
  license: { id: string };
  licenseKey: string;
  isRotated: boolean;
}

const SNIPPET_KEY = ["onboarding", "snippet"] as const;

export const snippetQuery = (mode: Mode, product: string, lang: SnippetLanguage, kind: SnippetKind) =>
  queryOptions({
    queryKey: [...SNIPPET_KEY, mode, product, lang, kind],
    queryFn: () => api<Snippet>("GET", withQuery("/v1/onboarding/snippet", { product, lang, kind })),
  });

export const createTestLicense = (productId: string) =>
  api<TestLicense>("POST", "/v1/onboarding/test-license", { productId });

export const firstVerifyStreamPath = (product: string) => withQuery("/v1/onboarding/first-verify/stream", { product });
