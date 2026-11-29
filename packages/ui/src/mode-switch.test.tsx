import assert from "node:assert/strict";
import { test } from "node:test";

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
const { environmentStyle } = await import("./mode-switch.tsx");

test("the text on the color of an environment takes the color with more contrast", () => {
  assert.equal(environmentStyle("#ff00ff").color, "#000000");
  assert.equal(environmentStyle("#ff22ff").color, "#000000");
  assert.equal(environmentStyle("#1e3a8a").color, "#ffffff");
  assert.equal(environmentStyle("#fde047").color, "#000000");
});
