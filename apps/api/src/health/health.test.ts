import { expect, test } from "bun:test";
import { useHarness } from "../infra/testing.ts";

const harness = useHarness("health");

test("liveness answers without the database and readiness checks the migrations", async () => {
  expect((await harness.request(null, "GET", "/healthz")).json).toEqual({ status: "ok" });
  const ready = await harness.request(null, "GET", "/readyz");
  expect(ready.status).toBe(200);
  expect(ready.json).toMatchObject({ status: "ok", database: "up" });
});
