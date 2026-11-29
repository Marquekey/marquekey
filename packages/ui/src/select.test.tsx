import assert from "node:assert/strict";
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
const { Select } = await import("./select.tsx");

test("a required select marks its visible combobox as required", () => {
  const html = renderToStaticMarkup(
    <Select id="x" required defaultValue="a">
      <option value="a">A</option>
    </Select>,
  );
  assert.match(html, /role="combobox"[^>]*aria-required="true"/);
});

test("a select without options and without a label still has an accessible name", () => {
  const html = renderToStaticMarkup(<Select />);
  assert.match(html, /role="combobox"[^>]*aria-label="Choose an option"/);
});
