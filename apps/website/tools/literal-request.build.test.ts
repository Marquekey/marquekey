import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { builtWith as builtWithData } from "../src/built-with/built-with.data.ts";
import { checkClaims, checkPages, expectedFiles, PENDING_MARKERS } from "./site-checks.ts";
import { listHtml } from "./sws.ts";

const APP_ROOT = resolve(import.meta.dirname, "..");
const JS_BUDGET_BYTES: Record<string, number> = {
  "/index.html": 50_000,
  "/how-it-works.html": 50_000,
  "/format.html": 60_000,
};
const DEFAULT_JS_BUDGET_BYTES = 30_000;

function budgetOf(path: string): number {
  const unlocalized = path.replace(/^\/(?:es|pt-br)\//i, "/");
  return JS_BUDGET_BYTES[unlocalized] ?? DEFAULT_JS_BUDGET_BYTES;
}

let outDir = "";

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), "marquekey-literal-"));
  process.env.PUBLIC_LAUNCH_DATE = "2026-12-01";
  const env = { ...process.env, PUBLIC_CLOUD_OPEN: "1" };
  const build = spawnSync("bun", ["run", "astro", "build", "--outDir", outDir], {
    cwd: APP_ROOT,
    env,
    encoding: "utf8",
  });
  if (build.status !== 0) {
    throw new Error(`astro build failed:\n${build.stdout}\n${build.stderr}`);
  }
  const seo = spawnSync("bun", ["tools/seo-sitemap.ts", outDir], { cwd: APP_ROOT, env, encoding: "utf8" });
  if (seo.status !== 0) {
    throw new Error(`seo-sitemap failed:\n${seo.stdout}\n${seo.stderr}`);
  }
}, 300_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe("the production build of the site", () => {
  test("has every page of the map in the languages that have it, in the sitemap, with titles, links and hreflang checked", () => {
    const sitemap = readFileSync(join(outDir, "sitemap.xml"), "utf8");
    for (const item of expectedFiles()) {
      expect(existsSync(join(outDir, item.file)), item.file).toBe(true);
    }
    for (const path of [
      "/pricing",
      "/format",
      "/compare",
      "/compare/keygen",
      "/security",
      "/legal/terms",
      "/legal/privacy",
      "/legal/cookies",
      "/blog",
      "/blog/introducing-marquekey",
      "/how-it-works",
      "/install",
      "/product",
      "/use-cases",
      "/enterprise",
      "/cloud",
      "/open-source",
      "/contact",
      "/brand",
      "/es/pricing",
      "/pt-br/format",
    ]) {
      expect(sitemap, path).toContain(`<loc>https://marquekey.com${path}</loc>`);
    }
    expect(existsSync(join(outDir, "blog/rss.xml"))).toBe(true);
  });

  test("passes the page, claims and foreign brand checks with every language complete", () => {
    expect(checkPages(outDir, false)).toEqual([]);
    expect(checkClaims(outDir)).toEqual([]);
  });

  test("blocks the release only on the pending items the user has to decide", () => {
    const blockers = checkPages(outDir, true);
    const allowed = new Set(["release"]);
    for (const problem of blockers) {
      expect(allowed.has(problem.check), `${problem.check}: ${problem.detail}`).toBe(true);
      const pending =
        PENDING_MARKERS.some((marker) => problem.detail.includes(marker)) || /lawyer review/.test(problem.detail);
      expect(pending, problem.detail).toBe(true);
    }
  });

  test("opens the cloud page to sign up and publishes no price amount", () => {
    const cloud = readFileSync(join(outDir, "cloud.html"), "utf8");
    expect(cloud).toContain("https://dashboard.marquekey.com/signup");
    expect(cloud).not.toContain('content="noindex');
    const pricing = readFileSync(join(outDir, "pricing.html"), "utf8");
    expect(pricing).not.toMatch(/\$\s?\d|USD\s?\d|"offers"/);
  });

  test("says nowhere that our products or other companies are related, and never shows ownProduct", () => {
    const forbidden =
      /our own product|our products|nuestros productos|nossos produtos|productos propios|produtos próprios|dogfood|we use it in|ownProduct|own-product|data-own/i;
    for (const path of [...listHtml(outDir), "/sitemap.xml"]) {
      expect(readFileSync(join(outDir, path), "utf8"), path).not.toMatch(forbidden);
    }
    const listed = builtWithData;
    const builtWith = readFileSync(join(outDir, "built-with.html"), "utf8");
    for (const entry of listed) {
      expect(builtWith).toContain(entry.name);
    }
    if (listed.length === 0) {
      expect(builtWith).toContain('content="noindex');
    } else {
      expect(builtWith).not.toContain('content="noindex');
    }
  });

  test("links the docs to docs.marquekey.com and never to the old host", () => {
    const pages = listHtml(outDir).map((path) => readFileSync(join(outDir, path), "utf8"));
    for (const html of pages) {
      expect(html).not.toContain("docs.marquekey.dev");
    }
    expect(pages.some((html) => html.includes("https://docs.marquekey.com"))).toBe(true);
  });

  test("keeps the JavaScript of each page inside its budget", () => {
    for (const path of listHtml(outDir)) {
      const html = readFileSync(join(outDir, path), "utf8");
      const scripts = [...html.matchAll(/(?:src|href)="(\/_assets\/[^"]+\.js)"/g)].map((match) => match[1] ?? "");
      const size = [...new Set(scripts)].reduce(
        (total, script) => total + gzipSync(readFileSync(join(outDir, script))).length,
        0,
      );
      expect(size, path).toBeLessThanOrEqual(budgetOf(path));
    }
  });
});
