import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../../../packages/platform/src/gate/gate.capabilities.ts";
import { legalReviewedAt, MAX_ROW_AGE_DAYS, staleRows } from "../src/compare/compare.data.ts";
import { locales } from "../src/infra/i18n.ts";
import { dynamicRoutes, staticRoutes } from "../src/infra/routes.ts";
import { productCatalog } from "../src/product/product.catalog.ts";

export const PENDING_MARKERS = [
  "[BORRADOR PENDIENTE DEL ABOGADO]",
  "[TEXTO DEL ABOGADO PENDIENTE]",
  "[RESUMEN DE RONDAS PENDIENTE]",
  "[RETENCION DE LOGS PENDIENTE]",
] as const;

export type Problem = { check: string; detail: string };

const EXAMPLE_VENDOR_FEATURES = new Set(["audit.export"]);

const CAPABILITY_NAMESPACES = [...new Set(Object.keys(CAPABILITIES).map((id) => id.split(".")[0]))];

export function htmlFileOf(path: string): string {
  return path === "" ? "index.html" : `${path}.html`;
}

export function expectedFiles(): { file: string; route: string; code: string }[] {
  const dynamic = dynamicRoutes().flatMap((item) => item.locales.map((code) => ({ route: item.route, code })));
  const fixed = staticRoutes.flatMap((item) => locales.map((locale) => ({ route: item.route, code: locale.code })));
  return [...dynamic, ...fixed].map(({ route, code }) => {
    const prefix = locales.find((locale) => locale.code === code)?.path;
    const tail = [prefix, route].filter((part) => part !== undefined && part !== "").join("/");
    return { file: htmlFileOf(tail), route, code };
  });
}

export function textOf(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/g, " ")
    .replace(/<style\b[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}

function mainOf(html: string): string {
  return textOf(html.match(/<main\b[\s\S]*<\/main>/)?.[0] ?? html);
}

type Add = (check: string, detail: string) => void;

function readPages(dist: string, add: Add): Map<string, string> {
  const html = new Map<string, string>();
  for (const item of expectedFiles()) {
    const path = join(dist, item.file);
    if (existsSync(path)) {
      html.set(item.file, readFileSync(path, "utf8"));
    } else {
      add("pages", `missing ${item.file}`);
    }
  }
  return html;
}

function checkIndexing(dist: string, html: Map<string, string>, release: boolean, add: Add): void {
  const sitemap = existsSync(join(dist, "sitemap.xml")) ? readFileSync(join(dist, "sitemap.xml"), "utf8") : "";
  for (const item of expectedFiles()) {
    const body = html.get(item.file);
    if (body === undefined || item.route === "404") {
      continue;
    }
    const noindex = /<meta name="robots" content="noindex/.test(body);
    const canonical = new URL(body.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? "https://invalid.invalid/")
      .pathname;
    if (!noindex && !sitemap.includes(`<loc>https://marquekey.com${canonical}</loc>`)) {
      add("sitemap", `${item.file} is not in sitemap.xml`);
    }
    if (release && noindex && item.route !== "built-with") {
      add("release", `${item.file} is noindex`);
    }
  }
}

function checkLanguages(html: Map<string, string>, add: Add): void {
  const translated = new Set(
    dynamicRoutes()
      .filter((item) => item.locales.length === locales.length)
      .map((item) => item.route),
  );
  for (const route of translated) {
    const english = mainOf(html.get(htmlFileOf(route)) ?? "");
    for (const locale of locales.filter((entry) => entry.path !== undefined)) {
      const other = mainOf(html.get(htmlFileOf(`${locale.path}/${route}`)) ?? "");
      if (other === "" || other === english) {
        add("languages", `/${locale.path}/${route} is missing or not translated`);
      }
    }
  }
}

function checkRelease(html: Map<string, string>, add: Add): void {
  for (const [file, body] of html) {
    for (const marker of PENDING_MARKERS) {
      if (body.includes(marker)) {
        add("release", `${file} still has ${marker}`);
      }
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(process.env.PUBLIC_LAUNCH_DATE ?? "")) {
    add("release", "PUBLIC_LAUNCH_DATE is not set to the launch day");
  }
  if (legalReviewedAt === null) {
    add("release", "the comparisons have no lawyer review (legalReviewedAt)");
  }
  for (const item of staleRows(new Date())) {
    add("compare-dates", `${item.slug}: row older than ${MAX_ROW_AGE_DAYS} days (${item.row.checkedAt})`);
  }
}

export function checkPages(dist: string, release: boolean): Problem[] {
  const problems: Problem[] = [];
  const add: Add = (check, detail) => problems.push({ check, detail });
  const html = readPages(dist, add);
  checkIndexing(dist, html, release, add);
  checkLanguages(html, add);
  if (release) {
    checkRelease(html, add);
  }
  return problems;
}

export function checkClaims(dist: string): Problem[] {
  const problems: Problem[] = [];
  const known = new Set(Object.keys(CAPABILITIES));
  const documented = new Set(productCatalog.flatMap((entry) => (entry.capability ? [entry.capability] : [])));
  const pattern = new RegExp(`(?<![\\w./@-])(?:${CAPABILITY_NAMESPACES.join("|")})\\.[a-zA-Z]+\\b(?!\\.[a-z])`, "g");
  for (const item of expectedFiles()) {
    const path = join(dist, item.file);
    if (!existsSync(path)) {
      continue;
    }
    for (const mention of new Set(
      textOf(readFileSync(path, "utf8").replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, " ")).match(pattern) ?? [],
    )) {
      if (EXAMPLE_VENDOR_FEATURES.has(mention)) {
        continue;
      }
      if (!known.has(mention)) {
        problems.push({ check: "claims", detail: `${item.file} names ${mention}, which is not a capability` });
      } else if (!documented.has(mention) && CAPABILITIES[mention as keyof typeof CAPABILITIES].tier !== "cloud") {
        problems.push({ check: "claims", detail: `${item.file} names ${mention} with no catalog entry` });
      }
    }
  }
  return problems;
}

export function report(problems: Problem[], name: string): number {
  if (problems.length === 0) {
    console.log(`${name}: ok`);
    return 0;
  }
  console.error(`${name}: ${problems.length} problems`);
  for (const problem of problems) {
    console.error(`  ${problem.check}: ${problem.detail}`);
  }
  return 1;
}
