import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@marquekey/i18n";

export const TEMPLATES_ROOT = join(import.meta.dirname, "..");

export const LOCALE_CODES = LOCALES.map((locale) => locale.code);

export const SNIPPET_PLACEHOLDERS = ["product", "publicKey", "server", "licenseKey"] as const;

export type SnippetPlaceholder = (typeof SNIPPET_PLACEHOLDERS)[number];

export type LocalizedText = Record<string, string>;

export interface CatalogTemplate {
  id: string;
  names: LocalizedText;
  descriptions: LocalizedText;
  catalog: object;
  suggestedPlan: {
    code: string;
    names: LocalizedText;
    features: string[];
    limits: Record<string, number>;
  };
}

export type SnippetLanguage = "typescript" | "go";

export type SnippetKind = "server" | "cli" | "desktop" | "react";

export interface SnippetValues {
  product: string;
  publicKeys: string[];
  server: string;
  licenseKey?: string | undefined;
}

export function listCatalogTemplates(root: string = TEMPLATES_ROOT): CatalogTemplate[] {
  return readdirSync(join(root, "catalog"))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(root, "catalog", name), "utf8")) as CatalogTemplate);
}

export function loadSnippet(language: SnippetLanguage, kind: SnippetKind, root: string = TEMPLATES_ROOT): string {
  return readFileSync(join(root, "snippets", language, `${kind}.snippet`), "utf8");
}

function publicKeysLiteral(language: SnippetLanguage, keys: string[]): string {
  const quoted = keys.map((key) => JSON.stringify(key));
  if (language === "go") {
    return `[]string{${quoted.join(", ")}}`;
  }
  return quoted.length === 1 ? (quoted[0] ?? "") : `[${quoted.join(", ")}]`;
}

export function renderSnippet(text: string, language: SnippetLanguage, values: SnippetValues): string {
  const literals: Record<SnippetPlaceholder, string | undefined> = {
    product: JSON.stringify(values.product),
    publicKey: publicKeysLiteral(language, values.publicKeys),
    server: JSON.stringify(values.server),
    licenseKey: values.licenseKey === undefined ? undefined : JSON.stringify(values.licenseKey),
  };
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) => literals[name as SnippetPlaceholder] ?? match);
}
