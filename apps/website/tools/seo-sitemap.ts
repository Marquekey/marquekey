import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { Glob } from "bun";
import { SITE_ORIGIN } from "../src/infra/site.config";
import { attributes, decodeHtml, escapeXml } from "./seo-html";
import { lastModified, sourcesFor } from "./seo-lastmod";
import { createOgSvg } from "./seo-og";
import { findSeoQualityViolations } from "./seo-quality";

const origin = SITE_ORIGIN;
const dist = process.argv[2] ?? "dist";
const errors: string[] = [];
const pages: {
  path: string;
  canonical: string;
  lang: string;
  alternates: { hreflang: string; href: string }[];
  title: string;
  description: string;
}[] = [];
const paths = new Set<string>();

function pathOf(file: string): string {
  return file === "index.html" ? "/" : `/${file.replace(/\.html$/, "").replace(/\/index$/, "")}`;
}

const htmlByFile = new Map<string, string>();
for await (const file of new Glob("**/*.html").scan(dist)) {
  htmlByFile.set(file, await Bun.file(`${dist}/${file}`).text());
  paths.add(pathOf(file));
}

for (const [file, html] of htmlByFile) {
  const path = pathOf(file);
  for (const violation of findSeoQualityViolations(path, html)) {
    errors.push(`${path}: ${violation.rule}: ${violation.snippet}`);
  }
  const metas = [...html.matchAll(/<meta\b[^>]*>/g)].map((match) => attributes(match[0]));
  const links = [...html.matchAll(/<link\b[^>]*>/g)].map((match) => attributes(match[0]));
  if (!metas.some((meta) => meta.name === "robots" && meta.content?.includes("noindex"))) {
    const canonical = links.filter((link) => link.rel === "canonical");
    if (canonical.length !== 1 || canonical[0]?.href !== `${origin}${path}`) {
      errors.push(`${path}: expected one self-referencing canonical`);
      continue;
    }
    pages.push({
      path,
      canonical: `${origin}${path}`,
      lang: attributes(html.match(/<html\b[^>]*>/)?.[0] ?? "").lang ?? "",
      alternates: links
        .filter((link) => link.hreflang)
        .map((link) => ({ hreflang: link.hreflang ?? "", href: link.href ?? "" })),
      title: decodeHtml(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ""),
      description: metas.find((meta) => meta.name === "description")?.content ?? "",
    });
  }
  for (const match of html.matchAll(/<a\b[^>]*>/g)) {
    const href = attributes(match[0]).href;
    if (href?.startsWith("/") && !href.startsWith("//")) {
      const target = new URL(href, origin).pathname;
      if (
        !paths.has(target) &&
        !(await Bun.file(`${dist}${target}`).exists()) &&
        !htmlByFile.has(`${target.slice(1)}.html`)
      ) {
        errors.push(`${path}: broken link ${href}`);
      }
    }
  }
}

const byUrl = new Map(pages.map((page) => [page.canonical, page]));
const titles = new Set<string>();
const descriptions = new Set<string>();
for (const page of pages) {
  if (titles.has(page.title) || descriptions.has(page.description)) {
    errors.push(`${page.path}: duplicate title or description`);
  }
  titles.add(page.title);
  descriptions.add(page.description);
  for (const alternate of page.alternates) {
    const target = byUrl.get(alternate.href);
    if (!target) {
      errors.push(`${page.path}: alternate ${alternate.href} is not an indexable page`);
    } else if (!target.alternates.some((link) => link.href === page.canonical)) {
      errors.push(`${page.path}: non-reciprocal alternate ${alternate.href}`);
    }
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

const entries = pages
  .sort((a, b) => a.path.localeCompare(b.path))
  .map((page) => {
    const alternates = page.alternates
      .map(
        (item) => `<xhtml:link rel="alternate" hreflang="${escapeXml(item.hreflang)}" href="${escapeXml(item.href)}"/>`,
      )
      .join("");
    const modified = lastModified(sourcesFor(page.path), process.cwd());
    const lastmod = modified === null ? "" : `<lastmod>${modified}</lastmod>`;
    return `<url><loc>${escapeXml(page.canonical)}</loc>${lastmod}${alternates}</url>`;
  });
for (const page of pages) {
  const imagePath = `${dist}/og${page.path === "/" ? "/index" : page.path}.png`;
  await mkdir(dirname(imagePath), { recursive: true });
  const renderer = new Resvg(createOgSvg(page.title, page.description), {
    font: {
      fontFiles: [resolve("tools/fonts/inter-variable-latin.ttf")],
      loadSystemFonts: false,
      defaultFontFamily: "Inter",
    },
  });
  await Bun.write(imagePath, renderer.render().asPng());
}
await Bun.write(
  `${dist}/sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${entries.join("")}</urlset>\n`,
);
await Bun.write(`${dist}/robots.txt`, `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
console.log(`seo-sitemap: ${pages.length} indexable pages checked, share images, sitemap.xml and robots.txt written`);
