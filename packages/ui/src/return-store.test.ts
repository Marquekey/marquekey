import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createReturnStore, isSameOriginPath } from "./return-store.ts";

const original = { window: globalThis.window, sessionStorage: globalThis.sessionStorage };
after(() => {
  Object.defineProperty(globalThis, "window", { value: original.window, configurable: true, writable: true });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: original.sessionStorage,
    configurable: true,
    writable: true,
  });
});

Object.defineProperty(globalThis, "window", {
  value: { location: { origin: "https://shop.example.test" } },
  configurable: true,
  writable: true,
});

const saved = new Map<string, string>();
Object.defineProperty(globalThis, "sessionStorage", {
  value: {
    setItem: (key: string, value: string) => saved.set(key, value),
    getItem: (key: string) => saved.get(key) ?? null,
    removeItem: (key: string) => saved.delete(key),
  },
  configurable: true,
  writable: true,
});

const UNSAFE = [
  "//evil.test",
  "https://evil.test",
  "/\\evil.test",
  "javascript:alert(1)",
  "/\t/evil.test",
  "/\n/evil.test",
  "\\\\evil.test",
  "",
  "orbit/trial",
];

test("only a path of this origin counts as a place to return to", () => {
  assert.equal(isSameOriginPath("/test/orbit/trial?plan=pro"), true);
  for (const path of UNSAFE) {
    assert.equal(isSameOriginPath(path), false, JSON.stringify(path));
  }
});

test("an unsafe stored return is neither pending nor taken", () => {
  const returns = createReturnStore("app.returnTo");
  for (const path of UNSAFE) {
    returns.remember(path);
    assert.equal(returns.isPending(), false, JSON.stringify(path));
    assert.equal(returns.take(), null, JSON.stringify(path));
  }
  returns.remember("/licenses");
  assert.equal(returns.isPending(), true);
  assert.equal(returns.take(), "/licenses");
  assert.equal(returns.isPending(), false);
});
