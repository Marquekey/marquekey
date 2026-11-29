import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { api } from "./api.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function answering(...responses: (Response | "offline")[]) {
  const keys: (string | undefined)[] = [];
  globalThis.fetch = (async (_path: string, init: RequestInit) => {
    keys.push((init.headers as Record<string, string>)["idempotency-key"]);
    const next = responses.shift();
    if (next === undefined || next === "offline") {
      throw new TypeError("offline");
    }
    return next;
  }) as typeof fetch;
  return keys;
}

const created = () => new Response(JSON.stringify({ id: "prd_1" }), { status: 201 });
const gateway = () => new Response("<html>504</html>", { status: 504 });

test("a retry after a gateway timeout sends the same idempotency key", async () => {
  const keys = answering(gateway(), created());
  await assert.rejects(api("POST", "/v1/products", { name: "Atlas" }), { code: "network_error" });
  await api("POST", "/v1/products", { name: "Atlas" });
  assert.equal(keys.length, 2);
  assert.ok(keys[0]);
  assert.equal(keys[1], keys[0]);
});

test("a retry after the network failed sends the same idempotency key", async () => {
  const keys = answering("offline", created());
  await assert.rejects(api("POST", "/v1/products", { name: "Borealis" }), { code: "network_error" });
  await api("POST", "/v1/products", { name: "Borealis" });
  assert.equal(keys[1], keys[0]);
});

test("an answered request, another body or another path gets a new key", async () => {
  const keys = answering(created(), created(), gateway(), created(), created());
  await api("POST", "/v1/products", { name: "Cygnus" });
  await api("POST", "/v1/products", { name: "Cygnus" });
  await assert.rejects(api("POST", "/v1/products", { name: "Draco" }), { code: "network_error" });
  await api("POST", "/v1/products", { name: "Draco 2" });
  await api("POST", "/v1/customers", { name: "Draco" });
  assert.equal(new Set(keys).size, 5);
});

test("a server error with a code is an answer and the retry gets a new key", async () => {
  const keys = answering(new Response(JSON.stringify({ code: "maintenance" }), { status: 503 }), created(), created());
  await assert.rejects(api("POST", "/v1/products", { name: "Eridanus" }), { code: "maintenance" });
  await api("POST", "/v1/products", { name: "Eridanus" });
  await api("POST", "/v1/products", { name: "Eridanus" });
  assert.equal(new Set(keys).size, 3);
});

test("a key the caller passed is never reused for a call without one", async () => {
  const keys = answering(gateway(), created());
  await assert.rejects(api("POST", "/v1/products", { name: "Fornax" }, { "idempotency-key": "own-key" }), {
    code: "network_error",
  });
  await api("POST", "/v1/products", { name: "Fornax" });
  assert.equal(keys[0], "own-key");
  assert.notEqual(keys[1], "own-key");
});

test("the key a caller passes wins and only POST gets one", async () => {
  const keys = answering(created(), new Response(null, { status: 204 }));
  await api("POST", "/v1/licenses/bulk", { previewToken: "t" }, { "idempotency-key": "caller-key" });
  await api("DELETE", "/v1/products/prd_1");
  assert.deepEqual(keys, ["caller-key", undefined]);
});
