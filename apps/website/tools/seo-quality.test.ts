import { expect, test } from "bun:test";
import { findSeoQualityViolations } from "./seo-quality";

const ld = (graph: unknown) => `<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`;
const head = (extra = "") =>
  `<html lang="en"><head><title>A sensible page title here</title><meta name="description" content="${"d".repeat(100)}"/><meta name="robots" content="index,follow,max-image-preview:large"/><link rel="icon" href="/f.svg"/><link rel="manifest" href="/m.webmanifest"/>${["og:image:width", "og:image:height", "og:image:alt", "og:locale", "og:site_name"].map((key) => `<meta property="${key}" content="x"/>`).join("")}<meta name="twitter:image:alt" content="x"/>${extra}</head><body><h1>t</h1><h2>s</h2></body></html>`;

test("accepts a complete internal page", () => {
  expect(findSeoQualityViolations("/scan", head(ld([{ "@type": "BreadcrumbList" }])))).toEqual([]);
});

test("flags a home page without Organization and WebSite", () => {
  const rules = findSeoQualityViolations("/", head(ld([{ "@type": "WebPage" }]))).map((item) => item.snippet);
  expect(rules).toEqual(["/: Organization", "/: WebSite"]);
});

test("flags images without alt or size and skipped headings", () => {
  const html = head(ld([{ "@type": "BreadcrumbList" }])).replace("<h2>s</h2>", '<h3>x</h3><img src="/a.png">');
  const rules = findSeoQualityViolations("/scan", html).map((item) => item.rule);
  expect(rules).toEqual(["img-alt", "img-size", "heading-order"]);
});

test("requires noindex on the 404 page and a complete BlogPosting", () => {
  expect(findSeoQualityViolations("/404", head())[0]?.rule).toBe("not-found-noindex");
  const rules = findSeoQualityViolations("/blog/x", head(ld([{ "@type": "BlogPosting", headline: "h" }]))).map(
    (item) => item.rule,
  );
  expect(rules).toContain("json-ld");
  expect(rules.filter((rule) => rule === "blog-posting").length).toBe(7);
});

test("flags out of range title and description lengths", () => {
  const html = head(ld([{ "@type": "BreadcrumbList" }])).replace("A sensible page title here", "Short");
  expect(findSeoQualityViolations("/scan", html).map((item) => item.rule)).toEqual(["title-length"]);
});

test("title length stops at 60 characters", () => {
  const ok = head(ld([{ "@type": "BreadcrumbList" }])).replace("A sensible page title here", "t".repeat(60));
  const long = head(ld([{ "@type": "BreadcrumbList" }])).replace("A sensible page title here", "t".repeat(61));
  expect(findSeoQualityViolations("/scan", ok)).toEqual([]);
  expect(findSeoQualityViolations("/scan", long).map((item) => item.rule)).toEqual(["title-length"]);
});

test("flags a table header cell without text", () => {
  const html = head(ld([{ "@type": "BreadcrumbList" }])).replace(
    "<h2>s</h2>",
    '<table><tr><th scope="col"></th><th scope="col"><span class="sr-only">Includes</span></th></tr></table>',
  );
  expect(findSeoQualityViolations("/scan", html).map((item) => item.rule)).toEqual(["empty-th"]);
});
