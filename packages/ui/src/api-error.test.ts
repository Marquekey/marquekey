import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, authRequest, failureOf, fieldMessageOf, isSessionExpired, sendJson } from "./api-error.ts";

function answer(status: number, body?: unknown) {
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status }),
    )) as unknown as typeof fetch;
}

test("an expired session sends to the sign-in page and a reauthentication does not", () => {
  assert.equal(isSessionExpired(new ApiError(401, { code: "unauthenticated" })), true);
  assert.equal(isSessionExpired(new ApiError(401, {})), true);
  assert.equal(isSessionExpired(new ApiError(401, { code: "reauth_required" })), false);
  assert.equal(isSessionExpired(new ApiError(403, { code: "unauthenticated" })), false);
  assert.equal(isSessionExpired(new Error("unauthenticated")), false);
});

test("sendJson returns the data, nothing for a 204 and an ApiError with the problem otherwise", async () => {
  answer(200, { id: "x" });
  assert.deepEqual(await sendJson("GET", "/v1/x"), { id: "x" });
  answer(204);
  assert.equal(await sendJson("DELETE", "/v1/x"), undefined);
  answer(409, { code: "conflict", detail: "taken" });
  await assert.rejects(sendJson("POST", "/v1/x", {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "conflict");
    assert.equal(error.message, "taken");
    return true;
  });
  globalThis.fetch = (() => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch;
  await assert.rejects(authRequest("GET", "/x"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    assert.equal(error.code, "network_error");
    return true;
  });
});

test("the message of the problem body wins over detail and the status is the last resort", () => {
  assert.equal(new ApiError(400, { message: "request failed", detail: "old" }).message, "request failed");
  assert.equal(new ApiError(400, { detail: "taken" }).message, "taken");
  assert.equal(new ApiError(400, {}).message, "Request failed with status 400");
});

test("a gateway answer without a problem code is a network error and one with a code is kept", async () => {
  for (const status of [502, 503, 504]) {
    answer(status, {});
    await assert.rejects(sendJson("POST", "/v1/x", {}), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, "network_error");
      return true;
    });
  }
  answer(503, { code: "capability_disabled", message: "off" });
  await assert.rejects(sendJson("POST", "/v1/x", {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "capability_disabled");
    return true;
  });
  answer(500, {});
  await assert.rejects(sendJson("POST", "/v1/x", {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, undefined);
    return true;
  });
});

test("failureOf turns a gateway answer into a network error and keeps any other problem", () => {
  assert.equal(failureOf(502, {}).code, "network_error");
  assert.equal(failureOf(504, { message: "x" }).code, "network_error");
  assert.equal(failureOf(503, { code: "capability_disabled" }).code, "capability_disabled");
  assert.equal(failureOf(409, {}).status, 409);
});

const nested = () =>
  new ApiError(400, { code: "invalid_request", message: "config.bucket: enter a bucket", setting: "config.bucket" });

test("the message of a field drops the name of the field", () => {
  assert.equal(fieldMessageOf(nested(), "config.bucket"), "enter a bucket");
});

test("a field that is not the setting of the error has no message", () => {
  assert.equal(fieldMessageOf(nested(), "config.region"), undefined);
});

test("the parent of the setting of the error has no message", () => {
  assert.equal(fieldMessageOf(nested(), "config"), undefined);
});

test("an error that is not of the API has no field message", () => {
  assert.equal(fieldMessageOf(new Error("config.bucket: enter a bucket"), "config.bucket"), undefined);
});

test("two rejections of one field show without repeating its name", () => {
  const twice = new ApiError(400, {
    code: "invalid_request",
    message: "slug: too short; slug: use lowercase letters",
    setting: "slug",
  });
  assert.equal(fieldMessageOf(twice, "slug"), "too short; use lowercase letters");
});
