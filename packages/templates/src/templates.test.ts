import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMBED_TARGET, embedTemplates, treeDifferences } from "./embed.ts";
import {
  LOCALE_CODES,
  listCatalogTemplates,
  loadSnippet,
  renderSnippet,
  SNIPPET_PLACEHOLDERS,
  type SnippetKind,
  type SnippetLanguage,
  TEMPLATES_ROOT,
} from "./index.ts";

const KINDS: Record<SnippetLanguage, SnippetKind[]> = {
  typescript: ["server", "cli", "desktop", "react"],
  go: ["server", "cli", "desktop"],
};

function codeLines(snippet: string): string[] {
  return snippet.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("import "));
}

test("there are four templates with names, descriptions and plan names in every locale", () => {
  const templates = listCatalogTemplates();
  expect(templates.map((template) => template.id).sort()).toEqual(["ai-on-prem", "blank", "desktop", "open-core"]);
  for (const template of templates) {
    for (const text of [template.names, template.descriptions, template.suggestedPlan.names]) {
      expect(Object.keys(text).sort()).toEqual([...LOCALE_CODES].sort());
      expect(Object.values(text).every((value) => value.trim().length > 0)).toBe(true);
    }
  }
});

test("every snippet exists and uses only the known placeholders", () => {
  const known = new Set<string>(SNIPPET_PLACEHOLDERS);
  for (const [language, kinds] of Object.entries(KINDS) as [SnippetLanguage, SnippetKind[]][]) {
    for (const kind of kinds) {
      const snippet = loadSnippet(language, kind);
      for (const match of snippet.matchAll(/\{\{(\w+)\}\}/g)) {
        expect(known.has(match[1] ?? "")).toBe(true);
      }
      expect(snippet).not.toMatch(/mk_(pub|lic)_/);
    }
    for (const name of SNIPPET_PLACEHOLDERS) {
      expect(loadSnippet(language, "server")).toContain(`{{${name}}}`);
    }
  }
});

test("the common case is three lines without the import, with one root or several", () => {
  const snippet = loadSnippet("typescript", "server");
  expect(codeLines(snippet)).toHaveLength(3);
  const base = { product: "prod_123", server: "https://licenses.example.com", licenseKey: "mk_lic_test_abc" };
  const single = renderSnippet(snippet, "typescript", { ...base, publicKeys: ["mk_pub_test_abc"] });
  expect(single).not.toMatch(/\{\{/);
  expect(codeLines(single)).toHaveLength(3);
  expect(single).toContain('publicKey: "mk_pub_test_abc"');
  expect(single).not.toContain("storage");
  const rotating = renderSnippet(snippet, "typescript", { ...base, publicKeys: ["mk_pub_live_a", "mk_pub_live_b"] });
  expect(rotating).toContain('publicKey: ["mk_pub_live_a", "mk_pub_live_b"]');
  expect(codeLines(rotating)).toHaveLength(3);
});

test("Go renders the public keys as a string slice", () => {
  const go = renderSnippet(loadSnippet("go", "server"), "go", {
    product: "prod_123",
    server: "https://licenses.example.com",
    publicKeys: ["mk_pub_live_a", "mk_pub_live_b"],
  });
  expect(go).toContain('PublicKeys: []string{"mk_pub_live_a", "mk_pub_live_b"}');
  expect(go).toContain("{{licenseKey}}");
});

test("the desktop snippet stores the license in the app data directory", () => {
  expect(loadSnippet("typescript", "desktop")).toContain('app.getPath("userData")');
});

test("the copy embedded in the CLI is what the generator produces", () => {
  const generated = mkdtempSync(join(tmpdir(), "templates-"));
  embedTemplates(TEMPLATES_ROOT, generated);
  expect(treeDifferences(generated, EMBED_TARGET)).toEqual([]);
});

test("the staleness check reports a changed, a missing and an extra file", () => {
  const generated = mkdtempSync(join(tmpdir(), "templates-"));
  embedTemplates(TEMPLATES_ROOT, generated);
  writeFileSync(join(generated, "snippets", "go", "server.snippet"), "{}\n");
  writeFileSync(join(generated, "snippets", "go", "extra.snippet"), "{}\n");
  expect(treeDifferences(generated, EMBED_TARGET).sort()).toEqual([
    "snippets/go/extra.snippet: missing in the copy",
    "snippets/go/server.snippet: differs",
  ]);
});
