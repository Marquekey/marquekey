import { expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { problemSchema } from "@marquekey/contracts/problem";
import { idempotencyKeys } from "@marquekey/db/idempotency";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { requireCredential } from "./authz.ts";
import type { App } from "./context.ts";
import { AppError } from "./errors.ts";
import { body, defineRoute, json, problemResponses } from "./http.ts";
import { purgeIdempotencyKeys, REPLAYED_HEADER } from "./idempotency.ts";
import { runConcurrently, type TestPrincipal, useHarness } from "./testing.ts";

const random = seededRandom("idempotency");
const owner = (): TestPrincipal => ({ vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null });

const createWidget = defineRoute({
  method: "post",
  path: "/v1/widgets",
  operationId: "widgets.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({ name: z.string().min(1), fail: z.boolean().optional(), direct: z.boolean().optional() })
      .openapi("WidgetInput"),
  ),
  responses: { 201: json(z.object({ id: z.string(), name: z.string() })), ...problemResponses },
});

const uploadBlob = defineRoute({
  method: "post",
  path: "/v1/blobs",
  operationId: "blobs.create",
  policy: requireCredential,
  request: { body: { content: { "application/octet-stream": { schema: z.string() } }, required: true } },
  responses: { 201: json(z.object({ bytes: z.array(z.number()) })), ...problemResponses },
});

const widgetRoutes = {
  file: "widgets/widgets.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(uploadBlob, async (c) => c.json({ bytes: [...new Uint8Array(await c.req.arrayBuffer())] }, 201));
    app.openapi(createWidget, async (c) => {
      const input = c.req.valid("json");
      const deps = c.var.deps;
      const principal = c.var.principal;
      const id = newId("evt_", deps.now());
      const row = { vendorId: principal.vendorId, key: `widget.${id}`, value: input.name };
      if (input.direct) {
        await deps.db.insert(vendorSettings).values(row);
        if (input.fail) {
          throw new AppError("invalid_request", defineMessage("failing on purpose"));
        }
        return c.json({ id, name: input.name }, 201);
      }
      await deps.db.transaction(async (tx) => {
        await tx.insert(vendorSettings).values(row);
        if (input.fail) {
          throw new AppError("invalid_request", defineMessage("failing on purpose"));
        }
      });
      return c.json({ id, name: input.name }, 201);
    });
  },
};

const harness = useHarness("idempotency", [widgetRoutes]);
const client = () =>
  harness.withRoutes([widgetRoutes], {
    ...AUTHZ_MATRIX,
    "widgets.create": { permission: "settings:manage", scope: "events:read", writes: "mode" },
    "blobs.create": { permission: "settings:manage", scope: "events:read", writes: "mode" },
  });

async function widgetsOf(vendorId: string) {
  const rows = await harness.db.select().from(vendorSettings).where(eq(vendorSettings.vendorId, vendorId));
  return rows.filter((row) => row.key.startsWith("widget."));
}

const withKey = (key: string) => ({ headers: { "idempotency-key": key } });

test("the same key and body replay the first response and create the resource once", async () => {
  const principal = owner();
  const first = await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-1"));
  expect(first.status).toBe(201);
  harness.clock.advance(60_000);
  const again = await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-1"));
  expect(again.status).toBe(201);
  expect(again.json).toEqual(first.json);
  expect(again.headers.get(REPLAYED_HEADER)).toBe("true");
  expect(await widgetsOf(principal.vendorId)).toHaveLength(1);
  const [stored] = await harness.db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.vendorId, principal.vendorId), eq(idempotencyKeys.key, "k-1")));
  expect(stored?.credential).toMatch(/^user:usr_/);
  expect(stored?.response).toMatch(/^v2\.1\./);
  expect(stored?.statusCode).toBe(201);
});

test("the same key with another body answers 409 idempotency_conflict", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-2"));
  const other = await client().request(principal, "POST", "/v1/widgets", { name: "b" }, withKey("k-2"));
  expect(other.status).toBe(409);
  expect(problemSchema.parse(other.json).code).toBe("idempotency_conflict");
  expect(await widgetsOf(principal.vendorId)).toHaveLength(1);
});

test("the body is compared by its JSON value, not by its key order", async () => {
  const principal = owner();
  const first = await client().request(principal, "POST", "/v1/widgets", { name: "a", fail: false }, withKey("k-3"));
  const again = await client().request(principal, "POST", "/v1/widgets", { fail: false, name: "a" }, withKey("k-3"));
  expect(again.json).toEqual(first.json);
});

test("two concurrent identical requests create one resource and answer the same response", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets", { name: "warm" });
  const results = await runConcurrently(2, () =>
    client().request(principal, "POST", "/v1/widgets", { name: "same" }, withKey("k-4")),
  );
  const responses = results.map((result) => (result.status === "fulfilled" ? result.value : null));
  expect(responses.map((response) => response?.status)).toEqual([201, 201]);
  expect(responses[0]?.json).toEqual(responses[1]?.json);
  expect((await widgetsOf(principal.vendorId)).filter((row) => row.value === "same")).toHaveLength(1);
});

test("two concurrent requests with the same key and different bodies create one resource and one 409", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets", { name: "warm" });
  const results = await runConcurrently(2, (index) =>
    client().request(principal, "POST", "/v1/widgets", { name: `body-${index}` }, withKey("k-4b")),
  );
  const statuses = results.map((result) => (result.status === "fulfilled" ? result.value.status : 0));
  expect(statuses.toSorted()).toEqual([201, 409]);
  expect((await widgetsOf(principal.vendorId)).filter((row) => String(row.value).startsWith("body-"))).toHaveLength(1);
});

test("a crash after the handler's writes and before commit leaves neither the resource nor the claim", async () => {
  const principal = owner();
  const seal = harness.deps.secrets.seal.bind(harness.deps.secrets);
  harness.deps.secrets.seal = async () => {
    throw new Error("crash before commit");
  };
  try {
    const crashed = await client().request(principal, "POST", "/v1/widgets", { name: "lost" }, withKey("k-crash"));
    expect(crashed.status).toBe(500);
  } finally {
    harness.deps.secrets.seal = seal;
  }
  expect(await widgetsOf(principal.vendorId)).toEqual([]);
  expect(
    await harness.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.vendorId, principal.vendorId)),
  ).toEqual([]);
  const retried = await client().request(principal, "POST", "/v1/widgets", { name: "lost" }, withKey("k-crash"));
  expect(retried.status).toBe(201);
  expect(await widgetsOf(principal.vendorId)).toHaveLength(1);
});

test("a handler that writes without its own transaction is covered by the same transaction", async () => {
  const principal = owner();
  const failed = await client().request(
    principal,
    "POST",
    "/v1/widgets",
    { name: "direct", direct: true, fail: true },
    withKey("k-direct"),
  );
  expect(failed.status).toBe(400);
  expect(await widgetsOf(principal.vendorId)).toEqual([]);
  const first = await client().request(
    principal,
    "POST",
    "/v1/widgets",
    { name: "direct", direct: true },
    withKey("k-d2"),
  );
  const again = await client().request(
    principal,
    "POST",
    "/v1/widgets",
    { name: "direct", direct: true },
    withKey("k-d2"),
  );
  expect(again.json).toEqual(first.json);
  expect(await widgetsOf(principal.vendorId)).toHaveLength(1);
});

test("a failed request frees its key and the same key works afterwards", async () => {
  const principal = owner();
  const failed = await client().request(principal, "POST", "/v1/widgets", { name: "x", fail: true }, withKey("k-5"));
  expect(failed.status).toBe(400);
  const retried = await client().request(principal, "POST", "/v1/widgets", { name: "x", fail: true }, withKey("k-5"));
  expect(retried.status).toBe(400);
  const ok = await client().request(principal, "POST", "/v1/widgets", { name: "x" }, withKey("k-5"));
  expect(ok.status).toBe(201);
});

test("a key is scoped to its vendor and mode", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-6"));
  const live = await client().request(
    { ...principal, mode: "live" },
    "POST",
    "/v1/widgets",
    { name: "b" },
    withKey("k-6"),
  );
  expect(live.status).toBe(201);
  const other = await client().request(owner(), "POST", "/v1/widgets", { name: "b" }, withKey("k-6"));
  expect(other.status).toBe(201);
});

test("after the TTL the key is new again and the purge removes old keys", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-7"));
  harness.clock.advance(25 * 3_600_000);
  const later = await client().request(principal, "POST", "/v1/widgets", { name: "b" }, withKey("k-7"));
  expect(later.status).toBe(201);
  expect(await widgetsOf(principal.vendorId)).toHaveLength(2);
  harness.clock.advance(25 * 3_600_000);
  expect(await purgeIdempotencyKeys(harness.deps)).toBeGreaterThanOrEqual(1);
});

test("a binary body reaches the handler intact and two bodies that differ only in invalid UTF-8 do not replay each other", async () => {
  const principal = owner();
  const first = Uint8Array.from([0xff, 0x00, 0xc3, 0x28, 0x80]);
  const second = Uint8Array.from([0xfe, 0x00, 0xc3, 0x28, 0x80]);
  const sent = await client().request(principal, "POST", "/v1/blobs", undefined, { ...withKey("k-bin"), raw: first });
  expect(sent.status).toBe(201);
  expect(sent.json).toEqual({ bytes: [...first] });
  const other = await client().request(principal, "POST", "/v1/blobs", undefined, { ...withKey("k-bin"), raw: second });
  expect(other.status).toBe(409);
});

test("an Idempotency-Key that is not visible ASCII answers 400", async () => {
  const response = await client().request(owner(), "POST", "/v1/widgets", { name: "a" }, withKey("with space"));
  expect(response.status).toBe(400);
});

test("a creating route documents the Idempotency-Key header", () => {
  const doc = client().app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
  const parameters = (doc.paths?.["/v1/widgets"]?.post?.parameters ?? []) as { name: string }[];
  expect(parameters.map((parameter) => parameter.name)).toContain("idempotency-key");
});

test("another user of the vendor replaying the key and body runs the handler with their own authorization", async () => {
  const principal = owner();
  const first = await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-8"));
  expect(first.status).toBe(201);
  const developer = await client().request(
    { ...principal, role: "developer" },
    "POST",
    "/v1/widgets",
    { name: "a" },
    withKey("k-8"),
  );
  expect(developer.status).toBe(403);
  expect(developer.headers.get(REPLAYED_HEADER)).toBeNull();
  const admin = await client().request(
    { ...principal, role: "admin" },
    "POST",
    "/v1/widgets",
    { name: "a" },
    withKey("k-8"),
  );
  expect(admin.status).toBe(201);
  expect(admin.json).not.toEqual(first.json);
  expect(await widgetsOf(principal.vendorId)).toHaveLength(2);
});

test("another API key of the vendor replaying the key and body runs the handler", async () => {
  const principal: TestPrincipal = { ...owner(), credential: "api_key" };
  const first = await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-9"));
  const second = await client().request(principal, "POST", "/v1/widgets", { name: "a" }, withKey("k-9"));
  expect([first.status, second.status]).toEqual([201, 201]);
  expect(second.headers.get(REPLAYED_HEADER)).toBeNull();
  expect(await widgetsOf(principal.vendorId)).toHaveLength(2);
});

test("the query string is part of the request hash", async () => {
  const principal = owner();
  await client().request(principal, "POST", "/v1/widgets?a=1", { name: "a" }, withKey("k-10"));
  const other = await client().request(principal, "POST", "/v1/widgets?a=2", { name: "a" }, withKey("k-10"));
  expect(other.status).toBe(409);
});

test("the purge removes expired keys in batches of the setting and counts them without reading them back", async () => {
  const vendorId = fixtureId(random, "ven_");
  await harness.db
    .insert(vendors)
    .values({ id: vendorId, name: "Purge", slug: vendorId.toLowerCase().replace("_", "-") });
  await harness.db.insert(instanceSettings).values({ key: "idempotency.purgeBatchSize", value: 100 });
  const now = harness.clock.now();
  const old = new Date(now.getTime() - 48 * 3_600_000);
  const row = (key: string, createdAt: Date) => ({
    vendorId,
    mode: "test" as const,
    credential: "cred",
    key,
    requestHash: "0".repeat(64),
    createdAt,
  });
  await harness.db.delete(idempotencyKeys);
  await harness.db
    .insert(idempotencyKeys)
    .values([...Array.from({ length: 230 }, (_, index) => row(`old-${index}`, old)), row("fresh", now)]);
  expect(await purgeIdempotencyKeys({ db: harness.db, now: () => now })).toBe(230);
  const kept = await harness.db.select({ key: idempotencyKeys.key }).from(idempotencyKeys);
  expect(kept.map((item) => item.key)).toEqual(["fresh"]);
});
