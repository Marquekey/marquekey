/// <reference types="bun" />

import { mock } from "bun:test";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));

const { CopyButtonView, copyText } = await import("./copy-button.tsx");

function withClipboard(clipboard: unknown, run: () => Promise<void>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true });
  return run().finally(() => {
    if (original) {
      Object.defineProperty(globalThis, "navigator", original);
    }
  });
}

test("copying says copied only when the browser accepted it", async () => {
  await withClipboard({ writeText: () => Promise.resolve() }, async () => {
    assert.equal(await copyText("secret"), "copied");
  });
  await withClipboard({ writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) }, async () => {
    assert.equal(await copyText("secret"), "failed");
  });
  await withClipboard(undefined, async () => {
    assert.equal(await copyText("secret"), "failed");
  });
});

test("a failed copy shows its message as visible text, not only as an icon and a screen reader label", () => {
  const message = "The browser did not allow copying. Select the text and copy it.";
  const failed = renderToStaticMarkup(createElement(CopyButtonView, { state: "failed", onCopy: () => undefined }));
  const visible = failed.replace(/<span class="sr-only"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "");
  assert.ok(visible.includes(message), failed);
  assert.match(failed, /role="alert"/);
  const idle = renderToStaticMarkup(createElement(CopyButtonView, { state: "idle", onCopy: () => undefined }));
  assert.ok(!idle.includes(message));
  assert.ok(!idle.includes('role="alert"'));
});
