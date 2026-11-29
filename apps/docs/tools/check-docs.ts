import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES } from "@marquekey/i18n";
import { CLI_REFERENCE_PAGE, THIRD_PARTY_PAGE } from "../src/docs/docs.pages.ts";
import {
  buildContent,
  type DocsPage,
  OPENAPI_FILE,
  parseFrontmatter,
  parseTranslationFrontmatter,
  readNav,
  readSourcePages,
  readTranslations,
} from "./build-content.ts";
import { API_ERRORS_PAGE, CLI_ERRORS_PAGE, errorCodePages, SDK_ERRORS_PAGE } from "./build-errors.ts";
import { SPEC_PAGE, VECTORS_PAGE } from "./build-format.ts";
import { MCP_REFERENCE_PAGE } from "./build-mcp.ts";
import { SDK_GO_REFERENCE_PAGE, SDK_TS_REFERENCE_PAGE } from "./build-sdk-reference.ts";
import { SDKS_PAGE } from "./build-sdks.ts";

const ALLOWED_HOSTS = ["github.com", "docs.docker.com", "datatracker.ietf.org", "stripe.com", "docs.stripe.com"];
const SOURCE_HASH = /^[0-9a-f]{12}$/;
const JSON_FENCE = /```json\n([\s\S]*?)```/g;
const SPANISH_CHARACTERS = /[áéíóúñÁÉÍÓÚÑ¿¡]/;
const SPANISH_WORDS =
  /\b(Inicio|Proyectos?|Equipos?|Miembros?|Usuarios?|Ajustes|Guardar|Crear|Cancelar|Eliminar|Cerrar|Enviar|Contraseña|Cuenta|Estado|Nombre|Fecha|Cargando|Buscar)\b/;
const GENERATED = [
  THIRD_PARTY_PAGE,
  CLI_REFERENCE_PAGE,
  MCP_REFERENCE_PAGE,
  SDK_TS_REFERENCE_PAGE,
  SDK_GO_REFERENCE_PAGE,
  API_ERRORS_PAGE,
  SDK_ERRORS_PAGE,
  CLI_ERRORS_PAGE,
  SDKS_PAGE,
  SPEC_PAGE,
  VECTORS_PAGE,
];
const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

export function findSpanishLines(text: string) {
  return text
    .split("\n")
    .map((line, index) => ({ line: index + 1, text: line.trim() }))
    .filter(({ text: line }) => SPANISH_CHARACTERS.test(line) || SPANISH_WORDS.test(line));
}

export function jsonBlockProblems(slug: string, source: string) {
  const problems: string[] = [];
  for (const [, block = ""] of source.matchAll(JSON_FENCE)) {
    try {
      JSON.parse(block);
    } catch (error) {
      problems.push(`9: ${slug} has a json block that is not valid JSON: ${String(error)}`);
    }
  }
  return problems;
}

export interface DocsCheckOptions {
  docsDir: string;
  repoRoot: string;
}

function sourceProblems(sources: Awaited<ReturnType<typeof readSourcePages>>) {
  const problems: string[] = [];
  for (const { slug, source } of sources) {
    try {
      parseFrontmatter(source);
    } catch (error) {
      problems.push(`6: ${slug} has invalid frontmatter: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const { line, text } of findSpanishLines(source)) {
      problems.push(`5: ${slug}:${line} is not in English: ${text}`);
    }
    problems.push(...jsonBlockProblems(slug, source));
  }
  return problems;
}

async function translationProblems(repoRoot: string, sources: Awaited<ReturnType<typeof readSourcePages>>) {
  const problems: string[] = [];
  for (const { code } of LOCALES) {
    if (code === "en") {
      continue;
    }
    for (const { slug, source } of (await readTranslations(repoRoot, code)).pages) {
      const label = `${code}/${slug}`;
      if (!sources.some((candidate) => candidate.slug === slug)) {
        problems.push(`8: the translation ${label} has no English page`);
      }
      try {
        const { frontmatter } = parseTranslationFrontmatter(source);
        if (!SOURCE_HASH.test(frontmatter.source)) {
          problems.push(`8: ${label} has a source that is not 12 hex characters: ${frontmatter.source}`);
        }
      } catch (error) {
        problems.push(`6: ${label} has invalid frontmatter: ${error instanceof Error ? error.message : String(error)}`);
      }
      problems.push(...jsonBlockProblems(label, source));
    }
  }
  return problems;
}

async function apiReferenceProblems(repoRoot: string, pages: DocsPage[]) {
  const openApi = JSON.parse(await readFile(join(repoRoot, OPENAPI_FILE), "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const expected = Object.entries(openApi.paths).flatMap(([path, item]) =>
    HTTP_METHODS.filter((method) => method in item).map((method) => `${method.toUpperCase()} ${path}`),
  );
  const documented = new Set(
    pages
      .filter((page) => page.slug.startsWith("api/") && page.slug !== "api/introduction")
      .flatMap((page) =>
        [...page.html.matchAll(/data-method="([a-z]+)">[A-Z]+<\/span><code>([^<]+)<\/code>/g)].map(
          ([, method = "", path = ""]) => `${method.toUpperCase()} ${path.replaceAll("&#39;", "'")}`,
        ),
      ),
  );
  return [
    ...expected.filter((route) => !documented.has(route)).map((route) => `10: ${route} is not in the API reference`),
    ...[...documented]
      .filter((route) => !expected.includes(route))
      .map((route) => `10: ${route} is not in the OpenAPI`),
  ];
}

function navProblems(pageSlugs: Set<string>, navEntries: string[], unlisted: Set<string>) {
  const problems: string[] = [];
  const navSlugs = new Set(navEntries);
  for (const slug of pageSlugs) {
    if (!navSlugs.has(slug) && !unlisted.has(slug)) {
      problems.push(`1: the page ${slug} is not in _nav.json`);
    }
  }
  for (const slug of navSlugs) {
    if (!pageSlugs.has(slug)) {
      problems.push(`1: _nav.json lists ${slug}, which does not exist`);
    }
    if (navEntries.indexOf(slug) !== navEntries.lastIndexOf(slug)) {
      problems.push(`1: _nav.json lists ${slug} more than once`);
    }
  }
  return problems;
}

export async function checkDocs(options: DocsCheckOptions): Promise<string[]> {
  const problems: string[] = [];
  const contentDir = join(options.docsDir, "content");
  const sources = await readSourcePages(contentDir);
  const navEntries = (await readNav(contentDir)).flatMap((section) => section.pages);
  const unlisted = new Set(errorCodePages().keys());
  const pageSlugs = new Set([...sources.map((source) => source.slug), ...GENERATED, ...unlisted]);

  problems.push(...navProblems(pageSlugs, navEntries, unlisted));
  problems.push(...sourceProblems(sources), ...(await translationProblems(options.repoRoot, sources)));
  if (problems.length > 0) {
    return problems;
  }

  const { locales } = await buildContent(options);
  const pages = [...new Set<DocsPage>([...locales.values()].flatMap((locale) => locale.pages))];
  const anchors = new Map(
    pages.map((page) => [page.slug, new Set([...page.html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id))]),
  );
  const isKnownTarget = (target: string, fromSlug: string) => {
    const [path = "", anchor] = target.split("#");
    const slug = path === "" ? fromSlug : path;
    return anchors.has(slug) && (anchor === undefined || Boolean(anchors.get(slug)?.has(anchor)));
  };

  for (const page of pages) {
    if (!pageSlugs.has(page.slug) && findSpanishLines(page.html).length > 0) {
      problems.push(`5: the API reference page ${page.slug} is not in English`);
    }
    for (const [, encoded = ""] of page.html.matchAll(/<a href="([^"]*)"/g)) {
      const href = encoded.replaceAll("&amp;", "&");
      const isExternal = /^https?:\/\//.test(href);
      if (isExternal && !ALLOWED_HOSTS.includes(new URL(href).hostname)) {
        problems.push(`3: ${page.slug} links to ${href}, outside the allowed hosts`);
      }
      const isInternal = href.startsWith("#") || (href.startsWith("/") && !href.startsWith("//"));
      if (!isExternal && (!isInternal || !isKnownTarget(href.replace(/^\//, ""), page.slug))) {
        problems.push(`2: ${page.slug} has a broken link to ${href}`);
      }
    }
  }
  problems.push(...(await apiReferenceProblems(options.repoRoot, pages)));
  return problems;
}

if (import.meta.main) {
  const docsDir = fileURLToPath(new URL("..", import.meta.url));
  const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const problems = await checkDocs({ docsDir, repoRoot });
  if (problems.length > 0) {
    console.error(`check-docs found ${problems.length} problems:\n${problems.join("\n")}`);
    process.exit(1);
  }
  console.log("check-docs: the documentation passes the checks");
}
