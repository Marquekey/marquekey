import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CAPABILITIES } from "../../../packages/platform/src/gate/gate.capabilities.ts";
import { competitors, staleRows } from "../src/compare/compare.data.ts";
import { comparedCapabilities, pricing } from "../src/pricing/pricing.data.ts";
import { productCatalog } from "../src/product/product.catalog.ts";
import { checkClaims, expectedFiles } from "./site-checks.ts";

function distWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "site-checks-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

describe("the product catalog of the site", () => {
  test("has the enterprise capabilities of the platform and no others", () => {
    const platform = Object.entries(CAPABILITIES)
      .filter(([, value]) => value.tier === "enterprise")
      .map(([id]) => id)
      .sort();
    const site = productCatalog.flatMap((entry) => (entry.capability ? [entry.capability] : [])).sort();
    expect(site).toEqual(platform);
  });

  test("marks every entry with the edition of its capability", () => {
    for (const entry of productCatalog.filter((item) => item.capability)) {
      expect(entry.edition).toBe("enterprise");
    }
  });

  test("has unique ids and a label in each language", () => {
    expect(new Set(productCatalog.map((entry) => entry.id)).size).toBe(productCatalog.length);
    for (const entry of productCatalog) {
      expect(entry.label.es).not.toBe(entry.label.en);
      expect(entry.label["pt-BR"]).not.toBe(entry.label.en);
    }
  });

  test("assigns every enterprise capability of a self-hosted plan to the catalog", () => {
    const ids = new Set(productCatalog.map((entry) => entry.id));
    for (const plan of pricing.selfHosted) {
      for (const feature of plan.features) {
        expect(ids.has(feature), feature).toBe(true);
      }
    }
  });
});

describe("pricing", () => {
  test("publishes no amount: only Community and Dev are free and the rest is Contact sales", () => {
    expect(pricing.selfHosted.filter((plan) => plan.free).map((plan) => plan.key)).toEqual(["community"]);
    expect(pricing.cloud.filter((plan) => plan.free).map((plan) => plan.key)).toEqual(["dev"]);
    for (const plan of [...pricing.selfHosted, ...pricing.cloud].filter((item) => !item.free)) {
      expect(plan.contactPlan, plan.key).not.toBeNull();
    }
  });

  test("assigns every enterprise capability of the platform to one edition", () => {
    const platform = Object.entries(CAPABILITIES)
      .filter(([, value]) => value.tier === "enterprise")
      .map(([id]) => id)
      .sort();
    expect([...comparedCapabilities()].sort()).toEqual(platform);
    expect(pricing.selfHosted.find((plan) => plan.key === "team")?.features).toEqual(
      expect.arrayContaining(["data.portability", "distribution.artifacts"]),
    );
    expect(pricing.selfHosted.find((plan) => plan.key === "business")?.features).toEqual(
      expect.arrayContaining(["events.siem", "trust.rotation"]),
    );
  });
});

describe("comparisons", () => {
  test("every row has an https source and a past date", () => {
    for (const item of competitors) {
      for (const row of [...item.strengths, ...item.differences]) {
        expect(new URL(row.source).protocol).toBe("https:");
        expect(Date.parse(row.checkedAt)).toBeLessThanOrEqual(Date.now());
      }
    }
  });

  test("a row older than 90 days is stale", () => {
    expect(staleRows(new Date("2026-11-25"))).toEqual([]);
    expect(staleRows(new Date("2027-02-24")).length).toBeGreaterThan(0);
    expect(staleRows(new Date("2027-02-23"))).toEqual([]);
  });

  test("no competitor page is about a closing service", () => {
    expect(competitors.map((item) => item.slug)).not.toContain("lemon-squeezy" as never);
  });
});

describe("the page checks", () => {
  test("every page of the map is expected in each language that has it", () => {
    const files = expectedFiles().map((item) => item.file);
    for (const file of [
      "pricing.html",
      "es/pricing.html",
      "pt-br/pricing.html",
      "format.html",
      "compare/keygen.html",
      "legal/privacy.html",
      "blog/introducing-marquekey.html",
      "how-it-works.html",
      "install.html",
      "cloud.html",
    ]) {
      expect(files).toContain(file);
    }
    expect(files).not.toContain("es/legal/privacy.html");
    expect(files).not.toContain("es/blog.html");
  });

  test("check-claims fails on a capability with no entry and on one that does not exist", () => {
    const dist = distWith({
      "pricing.html": "<main><p>Needs auth.sso and usage.fake</p></main>",
      "format.html": "<main>store.providers</main>",
    });
    const detail = checkClaims(dist).map((problem) => problem.detail);
    expect(detail.some((line) => line.includes("usage.fake"))).toBe(true);
    expect(detail.some((line) => line.includes("auth.sso"))).toBe(false);
  });
});
