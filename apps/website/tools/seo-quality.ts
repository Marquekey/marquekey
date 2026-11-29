import { attributes, decodeHtml, jsonLdItems } from "./seo-html";

export interface QualityViolation {
  rule: string;
  snippet: string;
}

const titleRange = [15, 60] as const;
const descriptionRange = [70, 160] as const;

function jsonLdTypes(html: string): Set<string> {
  return new Set(jsonLdItems(html).flatMap((item) => (typeof item["@type"] === "string" ? [item["@type"]] : [])));
}

type Add = (rule: string, snippet: string) => void;

function checkStructuredData(path: string, html: string, add: Add): void {
  const types = jsonLdTypes(html);
  if (path === "/" || /^\/(es|pt-br)$/.test(path)) {
    for (const type of ["Organization", "WebSite"]) {
      if (!types.has(type)) {
        add("json-ld", `${path}: ${type}`);
      }
    }
  } else if (!types.has("BreadcrumbList")) {
    add("json-ld", `${path}: BreadcrumbList`);
  }
  if (/\/blog\/(?!rss)[^/]+$/.test(path)) {
    const data = jsonLdItems(html).find((item) => item["@type"] === "BlogPosting");
    for (const key of [
      "headline",
      "description",
      "image",
      "datePublished",
      "dateModified",
      "author",
      "publisher",
      "mainEntityOfPage",
    ]) {
      if (!data?.[key]) {
        add("blog-posting", `${path}: ${key}`);
      }
    }
  }
}

function checkImages(path: string, html: string, add: Add): void {
  for (const match of html.matchAll(/<img\b[^>]*>/g)) {
    const image = attributes(match[0]);
    if (image.alt === undefined) {
      add("img-alt", `${path}: ${image.src ?? match[0]}`);
    }
    if (!image.width || !image.height) {
      add("img-size", `${path}: ${image.src ?? match[0]}`);
    }
  }
}

export function findSeoQualityViolations(path: string, html: string): QualityViolation[] {
  const violations: QualityViolation[] = [];
  const add = (rule: string, snippet: string) => violations.push({ rule, snippet });
  const metas = [...html.matchAll(/<meta\b[^>]*>/g)].map((match) => attributes(match[0]));
  const links = [...html.matchAll(/<link\b[^>]*>/g)].map((match) => attributes(match[0]));
  const noindex = metas.some((meta) => meta.name === "robots" && meta.content?.includes("noindex"));
  const isNotFound = path === "/404";
  if (isNotFound && !noindex) {
    add("not-found-noindex", path);
  }
  if (!html.includes("<html lang=")) {
    add("html-lang", path);
  }
  if (!links.some((link) => link.rel === "icon")) {
    add("favicon", path);
  }
  if (!links.some((link) => link.rel === "manifest")) {
    add("manifest", path);
  }
  for (const match of html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)) {
    if ((match[1] ?? "").replace(/<[^>]*>/g, "").trim() === "") {
      add("empty-th", `${path}: ${match[0].slice(0, 80)}`);
    }
  }
  if (noindex) {
    return violations;
  }
  const title = decodeHtml(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "").trim();
  const description = metas.find((meta) => meta.name === "description")?.content ?? "";
  if (title.length < titleRange[0] || title.length > titleRange[1]) {
    add("title-length", `${path}: ${title.length}`);
  }
  if (description.length < descriptionRange[0] || description.length > descriptionRange[1]) {
    add("description-length", `${path}: ${description.length}`);
  }
  const robots = metas.find((meta) => meta.name === "robots")?.content;
  if (!robots?.includes("index") || !robots.includes("max-image-preview:large")) {
    add("robots-meta", path);
  }
  for (const key of ["og:image:width", "og:image:height", "og:image:alt", "og:locale", "og:site_name"]) {
    if (!metas.some((meta) => meta.property === key && meta.content)) {
      add("open-graph", `${path}: ${key}`);
    }
  }
  if (!metas.some((meta) => meta.name === "twitter:image:alt" && meta.content)) {
    add("twitter-card", `${path}: twitter:image:alt`);
  }
  checkStructuredData(path, html, add);
  checkImages(path, html, add);
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((match) => Number(match[1]));
  levels.forEach((level, index) => {
    if (index > 0 && level > (levels[index - 1] ?? 0) + 1) {
      add("heading-order", `${path}: h${levels[index - 1]} -> h${level}`);
    }
  });
  return violations;
}
