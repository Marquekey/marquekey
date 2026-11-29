import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { LOCALES, type Locale } from "@marquekey/i18n";
import { Marked } from "marked";
import { z } from "zod";
import { CLI_REFERENCE_PAGE, THIRD_PARTY_PAGE } from "../src/docs/docs.pages.ts";
import { buildApiReference, escapeHtml } from "./build-api.ts";
import { cliReferencePage } from "./build-cli.ts";
import {
  API_ERRORS_PAGE,
  apiErrorsPage,
  CLI_ERRORS_PAGE,
  cliErrorsPage,
  errorCodePages,
  SDK_ERRORS_PAGE,
  sdkErrorsPage,
} from "./build-errors.ts";
import { SPEC_PAGE, specPage, VECTORS_PAGE, vectorsPage } from "./build-format.ts";
import { MCP_REFERENCE_PAGE, mcpReferencePage } from "./build-mcp.ts";
import {
  goReferencePage,
  SDK_GO_REFERENCE_PAGE,
  SDK_TS_REFERENCE_PAGE,
  typeScriptReferencePage,
} from "./build-sdk-reference.ts";
import { SDKS_PAGE, sdksPageSource } from "./build-sdks.ts";
import { thirdPartyLicensesPage } from "./third-party-licenses.ts";

const SAFE_LINK = /^(https:\/\/|http:\/\/|mailto:|#|\/(?!\/))/i;
export const OPENAPI_FILE = "apps/cli/internal/api/openapi.json";
export const COMMANDS_FILE = "apps/cli/commands.json";
const GENERATED_PAGES = [
  CLI_REFERENCE_PAGE,
  MCP_REFERENCE_PAGE,
  SDK_TS_REFERENCE_PAGE,
  SDK_GO_REFERENCE_PAGE,
  THIRD_PARTY_PAGE,
  API_ERRORS_PAGE,
  SDK_ERRORS_PAGE,
  CLI_ERRORS_PAGE,
  SDKS_PAGE,
  SPEC_PAGE,
  VECTORS_PAGE,
];
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n/;

const FrontmatterSchema = z.strictObject({
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(159),
});

const TranslationFrontmatterSchema = FrontmatterSchema.extend({ source: z.string() });

const SectionsSchema = z.record(z.string(), z.string());

const NavSchema = z.array(z.strictObject({ title: z.string().min(1), pages: z.array(z.string().min(1)).min(1) }));

export interface TocEntry {
  id: string;
  text: string;
  depth: number;
}

export interface DocsPage {
  slug: string;
  lang: Locale;
  title: string;
  description: string;
  html: string;
  toc: TocEntry[];
  isStale?: boolean;
}

export interface SearchEntry {
  slug: string;
  title: string;
  description: string;
  headings: string[];
  text: string;
  anchor?: string;
  method?: string;
}

export interface DocsNav {
  sections: { title: string; lang: Locale; pages: { slug: string; title: string; lang: Locale }[] }[];
}

export interface DocsSearch {
  pages: SearchEntry[];
}

export interface DocsIndex extends DocsNav, DocsSearch {}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

export async function readSourcePages(contentDir: string) {
  const entries = await readdir(contentDir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  return Promise.all(
    files.map(async (file) => ({
      slug: relative(contentDir, file).split(sep).join("/").replace(/\.md$/, ""),
      file,
      source: await readFile(file, "utf8"),
    })),
  );
}

export async function readNav(contentDir: string) {
  return NavSchema.parse(JSON.parse(await readFile(join(contentDir, "_nav.json"), "utf8")));
}

function splitFrontmatter(source: string) {
  const match = source.match(FRONTMATTER);
  if (!match) {
    throw new Error("missing frontmatter");
  }
  const fields = Object.fromEntries(
    (match[1] ?? "").split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
  return { fields, body: source.slice(match[0].length) };
}

export function parseFrontmatter(source: string) {
  const { fields, body } = splitFrontmatter(source);
  return { frontmatter: FrontmatterSchema.parse(fields), body };
}

export function parseTranslationFrontmatter(source: string) {
  const { fields, body } = splitFrontmatter(source);
  return { frontmatter: TranslationFrontmatterSchema.parse(fields), body };
}

export function sourceHash(source: string) {
  return createHash("sha256").update(source).digest("hex").slice(0, 12);
}

export async function readTranslations(
  repoRoot: string,
  locale: string,
): Promise<{ pages: Awaited<ReturnType<typeof readSourcePages>>; sections: Record<string, string> }> {
  const dir = join(repoRoot, "packages/i18n/locales", locale, "docs");
  if (!existsSync(dir)) {
    return { pages: [], sections: {} };
  }
  const sectionsFile = join(dir, "_sections.json");
  const sections = existsSync(sectionsFile)
    ? SectionsSchema.parse(JSON.parse(await readFile(sectionsFile, "utf8")))
    : {};
  return { pages: await readSourcePages(dir), sections };
}

function renderPage(options: { file: string; body: string; ids?: string[] }) {
  const { file, body, ids } = options;
  const headings: TocEntry[] = [];
  const usedIds = new Map<string, number>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }) {
        const base =
          text
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "section";
        const count = (usedIds.get(base) ?? 0) + 1;
        usedIds.set(base, count);
        const id = ids?.[headings.length] ?? (count === 1 ? base : `${base}-${count}`);
        const inner = this.parser.parseInline(tokens);
        headings.push({ id, text: plainText(inner), depth });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      code({ lang }) {
        return (lang ?? "").split(/\s+/).includes("hidden") ? "" : false;
      },
      html({ text }) {
        throw new Error(`${file}: raw HTML is not allowed in a page: ${text.trim()}`);
      },
      image({ href, title, text }) {
        if (!href.startsWith("/") || href.startsWith("//")) {
          throw new Error(`${file}: images are only allowed from this site, not ${href}`);
        }
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
        return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttribute}>`;
      },
      link({ href, title, tokens }) {
        if (!SAFE_LINK.test(href)) {
          throw new Error(
            `${file}: links are only allowed to https, http, mailto, this site or an anchor, not ${href}`,
          );
        }
        const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${escapeHtml(href)}"${titleAttribute}>${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
  const html = marked.parse(body, { async: false });
  return { html, headings };
}

function headingDifferences(english: TocEntry[], translated: TocEntry[]) {
  const differences: string[] = [];
  if (english.length !== translated.length) {
    differences.push(`${translated.length} headings, the English page has ${english.length}`);
  }
  for (const [position, heading] of english.entries()) {
    const other = translated[position];
    if (other && other.depth !== heading.depth) {
      differences.push(`heading ${position + 1} ("${other.text}") is h${other.depth}, English is h${heading.depth}`);
    }
  }
  return differences;
}

function toSearchEntry(page: DocsPage, isGenerated: boolean): SearchEntry {
  return {
    slug: page.slug,
    title: page.title,
    description: page.description,
    headings: page.toc.map((entry) => entry.text),
    text: isGenerated ? "" : plainText(page.html),
  };
}

export async function buildContent(options: { docsDir: string; repoRoot: string }) {
  const contentDir = join(options.docsDir, "content");
  const nav = await readNav(contentDir);
  const sources = await readSourcePages(contentDir);
  const generated = [
    [THIRD_PARTY_PAGE, await thirdPartyLicensesPage(options)],
    [CLI_REFERENCE_PAGE, await cliReferencePage(options)],
    [MCP_REFERENCE_PAGE, await mcpReferencePage(options)],
    [SDK_TS_REFERENCE_PAGE, await typeScriptReferencePage(options)],
    [SDK_GO_REFERENCE_PAGE, await goReferencePage(options)],
    [API_ERRORS_PAGE, apiErrorsPage()],
    [SDK_ERRORS_PAGE, sdkErrorsPage()],
    [CLI_ERRORS_PAGE, cliErrorsPage()],
    [SDKS_PAGE, await sdksPageSource(options.docsDir)],
    [SPEC_PAGE, await specPage(options.repoRoot)],
    [VECTORS_PAGE, await vectorsPage(options.repoRoot)],
  ] as const;
  for (const [slug, source] of [...generated, ...errorCodePages()]) {
    sources.push({ slug, file: slug, source });
  }

  const pages: DocsPage[] = [];
  const entries: SearchEntry[] = [];
  const englishHeadings = new Map<string, TocEntry[]>();
  for (const { slug, file, source } of sources) {
    const { frontmatter, body } = parseFrontmatter(source);
    const { html, headings } = renderPage({ file, body });
    englishHeadings.set(slug, headings);
    const page: DocsPage = {
      slug,
      lang: "en",
      ...frontmatter,
      html,
      toc: headings.filter((entry) => entry.depth <= 3),
    };
    pages.push(page);
    entries.push(toSearchEntry(page, GENERATED_PAGES.includes(slug)));
  }

  const apiReference = buildApiReference(JSON.parse(await readFile(join(options.repoRoot, OPENAPI_FILE), "utf8")));
  pages.push(...apiReference.pages.map((page) => ({ ...page, lang: "en" as Locale })));
  entries.push(...apiReference.entries);
  const titles = new Map(pages.map((page) => [page.slug, page.title]));
  const missing = nav.flatMap((section) => section.pages).filter((slug) => !titles.has(slug));
  if (missing.length > 0) {
    throw new Error(`_nav.json lists pages that do not exist: ${missing.join(", ")}`);
  }

  const files = new Map<string, string>();
  const locales = new Map<Locale, { pages: DocsPage[]; index: DocsIndex }>();
  for (const { code } of LOCALES) {
    const translations =
      code === "en"
        ? { pages: [], sections: {} as Record<string, string> }
        : await readTranslations(options.repoRoot, code);
    const translated = new Map<string, DocsPage>();
    for (const translation of translations.pages) {
      const english = sources.find((candidate) => candidate.slug === translation.slug);
      const expected = englishHeadings.get(translation.slug);
      if (!english || !expected || GENERATED_PAGES.includes(translation.slug)) {
        continue;
      }
      const { frontmatter, body } = parseTranslationFrontmatter(translation.source);
      const { source: translatedFrom, ...fields } = frontmatter;
      const { html, headings } = renderPage({
        file: translation.file,
        body,
        ids: expected.map((heading) => heading.id),
      });
      const differences = headingDifferences(expected, headings);
      if (differences.length > 0) {
        throw new Error(`${translation.file}: the headings do not match the English page:\n${differences.join("\n")}`);
      }
      translated.set(translation.slug, {
        slug: translation.slug,
        lang: code,
        ...fields,
        html,
        toc: headings.filter((entry) => entry.depth <= 3),
        ...(translatedFrom === sourceHash(english.source) ? {} : { isStale: true }),
      });
    }

    const localePages = pages.map((page) => translated.get(page.slug) ?? page);
    const localePage = new Map(localePages.map((page) => [page.slug, page]));
    const sectionTitle = (title: string): { title: string; lang: Locale } => {
      const translatedTitle = translations.sections[title];
      return translatedTitle === undefined ? { title, lang: "en" } : { title: translatedTitle, lang: code };
    };
    const index: DocsIndex = {
      sections: [...nav, ...apiReference.sections].map((section) => ({
        ...sectionTitle(section.title),
        pages: section.pages.map((slug) => ({
          slug,
          title: localePage.get(slug)?.title ?? slug,
          lang: localePage.get(slug)?.lang ?? ("en" as Locale),
        })),
      })),
      pages: entries.map((entry) => {
        const page = translated.get(entry.slug);
        return page ? toSearchEntry(page, false) : entry;
      }),
    };
    locales.set(code, { pages: localePages, index });
    files.set(`content/${code}/nav.json`, JSON.stringify({ sections: index.sections } satisfies DocsNav));
    files.set(`content/${code}/search.json`, JSON.stringify({ pages: index.pages } satisfies DocsSearch));
    for (const page of localePages) {
      files.set(`content/${code}/${page.slug}.json`, JSON.stringify(page));
    }
  }
  const english = locales.get("en");
  if (!english) {
    throw new Error("LOCALES must include en");
  }
  return { pages, index: english.index, files, locales };
}
