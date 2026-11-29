import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./auth.sign-in.page.tsx");

const original = globalThis.window.location;

function at(search: string) {
  Object.defineProperty(globalThis.window, "location", {
    value: { origin: "http://localhost", pathname: "/sign-in", search, hash: "" },
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  Object.defineProperty(globalThis.window, "location", { value: original, configurable: true, writable: true });
});

test("a social sign-in that came back with invalid_token shows why in an alert", () => {
  at("?error=invalid_token");
  const html = render(Page);
  assert.match(html, /<p role="alert"[^>]*>We could not sign you in with that account\./);
  assert.match(html, /Email me a sign-in link/);
});

test("a social sign-in that hit the rate limit says to wait", () => {
  at("?error=rate_limited");
  assert.match(render(Page), /role="alert"[^>]*>Too many sign-in attempts\. Try again later\./);
});

test("an unknown error code shows the generic reason and never the raw query text", () => {
  at("?error=%3Cb%3Ehello%3C%2Fb%3E_raw_code");
  const html = render(Page);
  assert.match(html, /role="alert"[^>]*>We could not finish the sign-in with that account\./);
  assert.doesNotMatch(html, /hello|raw_code/);
});

test("without an error the sign-in page shows no alert", () => {
  at("");
  assert.doesNotMatch(render(Page), /role="alert"/);
});

test("back from a social sign-in the page continues instead of asking for the email", () => {
  at("?signed-in=1");
  const html = render(Page);
  assert.match(html, /role="status"[^>]*>Finishing your sign-in/);
  assert.doesNotMatch(html, /Email me a sign-in link/);
});
