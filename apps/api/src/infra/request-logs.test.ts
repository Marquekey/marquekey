import { expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { Hono } from "hono";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { requireCredential } from "./authz.ts";
import type { App, AppEnv } from "./context.ts";
import { body, defineRoute, json, problemResponses } from "./http.ts";
import { REDACTED, redactFields, requestLogs } from "./request-logs.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";

const random = seededRandom("request-logs");

const rotate = defineRoute({
  method: "post",
  path: "/v1/gadgets/rotate",
  operationId: "gadgets.rotate",
  policy: requireCredential,
  secrets: ["password", "secret"],
  request: body(
    z.strictObject({ name: z.string(), password: z.string(), nested: z.strictObject({ password: z.string() }) }),
  ),
  responses: { 200: json(z.object({ name: z.string(), secret: z.string() })), ...problemResponses },
});

const routes = {
  file: "gadgets/gadgets.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(rotate, (c) => c.json({ name: c.req.valid("json").name, secret: "mk_whsec_plaintext-value" }, 200));
  },
};

const harness = useHarness("request_logs", [routes]);
const client = () =>
  harness.withRoutes([routes], { ...AUTHZ_MATRIX, "gadgets.rotate": { permission: "settings:manage" } });

const principal = (mode: "test" | "live"): TestPrincipal => ({
  vendorId: fixtureId(random, "ven_"),
  mode,
  resellerId: null,
});

const INPUT = { name: "n", password: "hunter2-password", nested: { password: "nested-password" } };

test("a request in test mode is logged with its x-secrets fields redacted in both bodies", async () => {
  const who = principal("test");
  harness.requestLogs.length = 0;
  const response = await client().request(who, "POST", "/v1/gadgets/rotate", INPUT, {
    headers: { "idempotency-key": "idem-key-zz9", "user-agent": "tests" },
  });
  expect(response.status).toBe(200);
  const [entry] = harness.requestLogs;
  expect(harness.requestLogs).toHaveLength(1);
  expect(entry).toMatchObject({
    vendorId: who.vendorId,
    mode: "test",
    method: "POST",
    route: "/v1/gadgets/rotate",
    status: 200,
    code: null,
    operationId: "gadgets.rotate",
    credentialKind: "cookie",
    requestBody: { name: "n", password: REDACTED, nested: { password: REDACTED } },
    responseBody: { name: "n", secret: REDACTED },
  });
  expect(entry?.headers).toEqual({
    "idempotency-key": "idem-key-zz9",
    "marquekey-mode": "test",
    "user-agent": "tests",
  });
  const text = JSON.stringify(entry);
  expect(text).not.toContain("hunter2-password");
  expect(text).not.toContain("nested-password");
  expect(text).not.toContain("plaintext-value");
});

test("a failed request in test mode is logged with its error code", async () => {
  harness.requestLogs.length = 0;
  const response = await client().request(principal("test"), "POST", "/v1/gadgets/rotate", { ...INPUT, extra: 1 });
  expect(response.status).toBe(400);
  expect(harness.requestLogs.map((entry) => [entry.status, entry.code])).toEqual([[400, "invalid_request"]]);
  expect(JSON.stringify(harness.requestLogs)).not.toContain("hunter2-password");
});

test("nothing is logged in live mode nor without a vendor credential", async () => {
  harness.requestLogs.length = 0;
  const live = await client().request(principal("live"), "POST", "/v1/gadgets/rotate", INPUT);
  expect(live.status).toBe(200);
  await client().request(null, "POST", "/v1/gadgets/rotate", INPUT);
  expect(harness.requestLogs).toEqual([]);
});

test("redaction walks arrays and objects and leaves other fields alone", () => {
  expect(redactFields({ a: [{ secret: 1, b: 2 }], secret: { c: 3 } }, new Set(["secret"]))).toEqual({
    a: [{ secret: REDACTED, b: 2 }],
    secret: REDACTED,
  });
});

const MEBIBYTE = 1024 * 1024;

async function pulledByUpload(contentType: string) {
  let pulled = 0;
  let pulledWhenHandlerRan = -1;
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", { now: () => new Date() } as never);
    await next();
  });
  app.use("*", requestLogs);
  app.put("/v1/artifacts/:id/files/:fileId/content", async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    pulledWhenHandlerRan = pulled;
    await c.req.raw.body?.cancel();
    return c.json({ ok: true });
  });
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= 64) {
        controller.close();
        return;
      }
      pulled += 1;
      controller.enqueue(new Uint8Array(MEBIBYTE));
    },
  });
  const response = await app.request("http://localhost/v1/artifacts/a/files/f/content", {
    method: "PUT",
    body,
    headers: { "content-type": contentType },
    duplex: "half",
  } as RequestInit);
  expect(response.status).toBe(200);
  return pulledWhenHandlerRan;
}

test("an upload that is not JSON is never read by the request log", async () => {
  expect(await pulledByUpload("application/octet-stream")).toBeLessThanOrEqual(2);
});

test("a JSON body of unknown length is read only up to the largest body a request log keeps", async () => {
  expect(await pulledByUpload("application/json")).toBeLessThanOrEqual(4);
});

const upload = defineRoute({
  method: "put",
  path: "/v1/gadgets/blob",
  operationId: "gadgets.blob",
  policy: requireCredential,
  responses: { 200: json(z.object({ bytes: z.number() })), ...problemResponses },
});

const uploadRoutes = {
  file: "gadgets/gadgets.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(upload, async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }, 200));
  },
};

test("a body that is not JSON or is over the setting is logged by its declared size without its content", async () => {
  harness.requestLogs.length = 0;
  const blobs = harness.withRoutes([uploadRoutes], {
    ...AUTHZ_MATRIX,
    "gadgets.blob": { permission: "settings:manage" },
  });
  const binary = await blobs.request(principal("test"), "PUT", "/v1/gadgets/blob", undefined, {
    raw: new Uint8Array(4096),
    headers: { "content-length": "4096" },
  });
  expect(binary.status).toBe(200);
  const large = { ...INPUT, name: "x".repeat(100_000) };
  const bytes = JSON.stringify(large).length;
  const oversized = await client().request(principal("test"), "POST", "/v1/gadgets/rotate", large, {
    headers: { "content-length": String(bytes) },
  });
  expect(oversized.status).toBe(200);
  expect(harness.requestLogs.map((entry) => entry.requestBody)).toEqual([
    { unparsed: true, bytes: 4096 },
    { truncated: true, bytes },
  ]);
});
