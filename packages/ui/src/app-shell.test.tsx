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
    i18n: { _: (descriptor: { message?: string; id: string }) => descriptor.message ?? descriptor.id },
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));
mock.module("@lingui/core/macro", () => ({
  msg: (strings: TemplateStringsArray) => ({ id: strings[0], message: strings[0] }),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));
const { AppShell } = await import("./app-shell.tsx");

test("the actions of the header wrap on a phone instead of pushing the page sideways", () => {
  const html = renderToStaticMarkup(
    <AppShell brand="Brand" actions={<span>actions</span>}>
      body
    </AppShell>,
  );
  assert.match(
    html,
    /<div class="ml-auto[^"]*\bflex-wrap\b[^"]*\bmin-w-0\b|<div class="ml-auto[^"]*\bmin-w-0\b[^"]*\bflex-wrap\b/,
  );
});
