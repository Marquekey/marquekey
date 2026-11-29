import assert from "node:assert/strict";
import { test } from "node:test";
import "./testing.tsx";
import { apiPath, apiRoot, homeHref, isTestPath, storeBasepath } from "./mode.ts";
import { formatMoney } from "./money.ts";
import { parseInstance } from "./return-to.ts";

test("the test prefix is recognised only as a whole path segment", () => {
  assert.equal(isTestPath("/test"), true);
  assert.equal(isTestPath("/test/acme"), true);
  assert.equal(isTestPath("/testing/acme"), false);
  assert.equal(storeBasepath("/test/acme/buy"), "/test");
  assert.equal(storeBasepath("/acme"), "");
});

test("on the host of a vendor the store is mounted at /store and /test/store", () => {
  assert.equal(storeBasepath("/store"), "/store");
  assert.equal(storeBasepath("/store/acme/buy"), "/store");
  assert.equal(storeBasepath("/test/store/acme"), "/test/store");
  assert.equal(storeBasepath("/stores/acme"), "");
});

test("the home of the store keeps its base path on every host", () => {
  assert.equal(homeHref("/test/licenses", null), "/test/");
  assert.equal(homeHref("/store/acme/buy", null), "/store/");
  assert.equal(homeHref("/acme/buy", null), "/");
  assert.equal(homeHref("/test/s/acme/pay/tok", "/test/s/acme"), "/test/s/acme/");
});

test("on the public host the site root of the page is the basepath and prefixes every API call", () => {
  assert.equal(storeBasepath("/test/s/acme/server/buy", "/test/s/acme"), "/test/s/acme");
  assert.equal(storeBasepath("/s/acme", "/s/acme"), "/s/acme");
  assert.equal(apiPath("/v1/store/me", "/test/s/acme"), "/test/s/acme/v1/store/me");
  assert.equal(apiPath("/v1/store/me", null), "/v1/store/me");
  assert.equal(isTestPath("/test/s/acme"), true);
});

test("amounts are formatted from the smallest unit of their currency", () => {
  assert.equal(formatMoney(2320, "usd"), "$23.20");
  assert.equal(formatMoney(1500, "jpy"), "¥1,500");
});

test("only a base64url thumbprint is kept as the instance", () => {
  const jkt = "oFw-T3VJ4vpKBpyjjwULsqWCfn4k2bgRG5HkmuwIVuw";
  assert.equal(parseInstance(jkt), jkt);
  assert.equal(parseInstance("<script>"), null);
  assert.equal(parseInstance(null), null);
});

test("apiRoot keeps the API root apart from the router basepath", () => {
  assert.equal(apiRoot("/store/sign-in", null), "");
  assert.equal(apiRoot("/test/store/sign-in", null), "/test");
  assert.equal(apiRoot("/test/s/acme/sign-in", "/test/s/acme"), "/test/s/acme");
});
