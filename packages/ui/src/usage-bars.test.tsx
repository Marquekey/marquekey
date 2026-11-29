import assert from "node:assert/strict";
import { test } from "node:test";
import { i18n } from "@lingui/core";
import { renderToStaticMarkup } from "react-dom/server";

i18n.loadAndActivate({ locale: "en", messages: {} });

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};
mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children?: unknown }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));
mock.module("@lingui/core/macro", () => ({
  msg: (strings: TemplateStringsArray) => ({ id: strings.join(""), message: strings.join("") }),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));
const { UsageBars } = await import("./usage-bars.tsx");

const daily = { "2026-10-01": 4, "2026-10-02": 8, "2026-10-03": 12 };

test("the warning color starts above what is included and prepaid, not above what is included", () => {
  const html = renderToStaticMarkup(<UsageBars daily={daily} included={5} prepaid={4} label="Daily" />);
  assert.equal(html.match(/bg-warning/g)?.length, 1);
  assert.match(html, /Dashed line: 9 included and prepaid/);
  const withoutPrepaid = renderToStaticMarkup(<UsageBars daily={daily} included={5} label="Daily" />);
  assert.equal(withoutPrepaid.match(/bg-warning/g)?.length, 2);
  assert.match(withoutPrepaid, /Dashed line: 5 included/);
});

test("the table for screen readers marks each day over what is covered, with the day formatted", () => {
  const html = renderToStaticMarkup(<UsageBars daily={daily} included={5} prepaid={4} label="Daily" />);
  assert.match(html, /<th scope="col">Over what is covered<\/th>/);
  assert.equal(html.match(/<td>Yes<\/td>/g)?.length, 1);
  assert.equal(html.match(/<td>No<\/td>/g)?.length, 2);
  assert.doesNotMatch(html, /<th scope="row">2026-10-03<\/th>/);
  assert.match(html, /title="[^"]*12, over what is covered"/);
});

test("the table for screen readers sits in a wrapper that clips it, because a table does not shrink to one pixel", () => {
  const html = renderToStaticMarkup(<UsageBars daily={daily} included={5} label="Daily" />);
  assert.match(html, /<div class="sr-only"><table>/);
});
