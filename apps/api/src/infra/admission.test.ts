import { expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { instanceSettings } from "@marquekey/db/settings";
import { PUBLIC } from "./authz.ts";
import type { App } from "./context.ts";
import { defineRoute, json, problemResponses } from "./http.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("admission");

function heldRoute() {
  const held: (() => void)[] = [];
  const route = defineRoute({
    method: "get",
    path: "/v1/public/admission-probe",
    operationId: "admissionProbe.get",
    policy: PUBLIC,
    responses: { 200: json(z.object({ served: z.boolean() })), ...problemResponses },
  });
  const module = {
    file: "admission-probe/admission-probe.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(route, async (c) => {
        await new Promise<void>((resolve) => held.push(resolve));
        return c.json({ served: true }, 200);
      });
    },
  };
  const client = harness.withRoutes([...ROUTE_MODULES, module]);
  return { client, held };
}

async function setLimits(inFlight: number, queueMilliseconds: number) {
  for (const [key, value] of [
    ["instanceChannel.inFlightPerProcess", inFlight],
    ["instanceChannel.queueMilliseconds", queueMilliseconds],
  ] as const) {
    await harness.db
      .insert(instanceSettings)
      .values({ key, value })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
  }
}

async function until(check: () => boolean) {
  while (!check()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("the instance channel answers 503 with Retry-After to what does not fit and serves the rest", async () => {
  await setLimits(2, 0);
  const { client, held } = heldRoute();
  const started = performance.now();
  const requests = Array.from({ length: 50 }, () => client.request(null, "GET", "/v1/public/admission-probe"));
  const rejected = await Promise.all(requests.slice(2));
  const rejectedIn = performance.now() - started;
  await until(() => held.length === 2);
  for (const release of held) {
    release();
  }
  const served = await Promise.all(requests.slice(0, 2));
  expect(served.map((response) => response.status)).toEqual([200, 200]);
  expect(new Set(rejected.map((response) => response.status))).toEqual(new Set([503]));
  expect(rejected[0]?.json).toMatchObject({ code: "service_unavailable" });
  expect(rejected[0]?.headers.get("retry-after")).toBe("1");
  expect(rejectedIn).toBeLessThan(5_000);
});

test("a request waits its turn for the queue time and leaves with 503 when the turn does not come", async () => {
  await setLimits(1, 300);
  const { client, held } = heldRoute();
  const first = client.request(null, "GET", "/v1/public/admission-probe");
  await until(() => held.length === 1);
  const queued = client.request(null, "GET", "/v1/public/admission-probe");
  const late = client.request(null, "GET", "/v1/public/admission-probe");
  await new Promise((resolve) => setTimeout(resolve, 50));
  held[0]?.();
  await until(() => held.length === 2);
  expect((await late).status).toBe(503);
  held[1]?.();
  expect([(await first).status, (await queued).status]).toEqual([200, 200]);
});

test("the panel routes are not gated", async () => {
  await setLimits(1, 0);
  const { client, held } = heldRoute();
  const blocking = client.request(null, "GET", "/v1/public/admission-probe");
  await until(() => held.length === 1);
  const panel = await client.request(null, "GET", "/healthz");
  expect(panel.status).toBe(200);
  held[0]?.();
  expect((await blocking).status).toBe(200);
});
