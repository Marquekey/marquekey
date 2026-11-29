import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { goTo } from "./go-to.ts";

const visited: string[] = [];

function stubWindow() {
  visited.length = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { assign: (href: string) => visited.push(href) } },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

test("a safe address is followed", () => {
  stubWindow();
  goTo("https://billing.stripe.com/p/session/test_1", "/test/portal/");
  assert.deepEqual(visited, ["https://billing.stripe.com/p/session/test_1"]);
});

test("an unsafe address goes to the fallback instead of staying on the page", () => {
  stubWindow();
  goTo("javascript:alert(document.domain)", "/test/portal/");
  goTo("//evil.example.test", "/");
  assert.deepEqual(visited, ["/test/portal/", "/"]);
});
