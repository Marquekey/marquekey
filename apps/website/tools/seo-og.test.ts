import { expect, test } from "bun:test";
import { createOgSvg, wrapTitle } from "./seo-og";

test("wraps long titles into at most three lines", () => {
  const lines = wrapTitle("Sell your self-hosted software like a SaaS with signed licenses everywhere today");
  expect(lines.length).toBeLessThanOrEqual(3);
  expect(lines.every((line) => line.length <= 30)).toBe(true);
});

test("escapes markup in the share image", () => {
  const svg = createOgSvg("A & B <script>", "x");
  expect(svg).toContain("A &amp; B &lt;script&gt;");
  expect(svg).toContain('width="1200" height="630"');
});
