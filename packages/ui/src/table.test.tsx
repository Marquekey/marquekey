import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};
mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));
const { Table } = await import("./table.tsx");

test("the scroll container of a table is positioned so its screen-reader-only cells cannot widen the page", () => {
  const html = renderToStaticMarkup(
    <Table label="Rows">
      <tbody />
    </Table>,
  );
  assert.match(html, /<div[^>]*class="[^"]*\brelative\b[^"]*\boverflow-x-auto\b/);
});

test("a table whose last header is visually hidden keeps that actions column in view while the rest scrolls", () => {
  const html = renderToStaticMarkup(
    <Table label="Rows">
      <thead>
        <tr>
          <th>Name</th>
          <th>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody />
    </Table>,
  );
  assert.match(html, /<table[^>]*class="[^"]*\bactions-column\b/);
  const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
  const rule = css.slice(css.indexOf("@utility actions-column"));
  assert.match(
    rule,
    /&:has\(thead th:last-child > \.sr-only:only-child\) :is\(th, td\):last-child:not\(\[colspan\]\) \{[^}]*position: sticky;\s*right: 0;/,
  );
});
