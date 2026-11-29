import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "./api-error.ts";
import { shouldRetry } from "./retry-policy.ts";

test("a refused or missing resource is not retried and a server failure is, up to three times", () => {
  for (const status of [401, 403, 404]) {
    assert.equal(shouldRetry(0, new ApiError(status, { code: "x" })), false, String(status));
  }
  assert.equal(shouldRetry(0, new ApiError(500, { code: "x" })), true);
  assert.equal(shouldRetry(2, new TypeError("network")), true);
  assert.equal(shouldRetry(3, new TypeError("network")), false);
});
