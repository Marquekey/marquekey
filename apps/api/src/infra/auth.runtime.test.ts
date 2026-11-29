import { expect, test } from "bun:test";
import { instanceSettings } from "@marquekey/db/settings";
import { inArray } from "drizzle-orm";
import { createAuthRuntime } from "./auth.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("auth_runtime");

test("a transient failure while building the auth does not stay cached: the next call builds it", async () => {
  let selects = 0;
  const db = new Proxy(harness.db, {
    get(target, property, receiver) {
      if (property === "select") {
        selects += 1;
        if (selects === 3) {
          throw new Error("connection reset");
        }
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const { auth: _auth, ...base } = harness.deps;
  const runtime = createAuthRuntime({ ...base, db });
  await expect(runtime.get()).rejects.toThrow("connection reset");
  expect(typeof (await runtime.get()).handler).toBe("function");
});

test("a change of an auth setting rebuilds the auth even when its updated_at does not move past the latest one", async () => {
  const at = new Date("2026-01-01T00:00:00.000Z");
  const later = new Date("2026-06-01T00:00:00.000Z");
  const write = (key: string, value: number, updatedAt: Date) =>
    harness.db
      .insert(instanceSettings)
      .values({ key, value, updatedAt })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedAt } });
  await write("auth.passwordMinLength", 12, later);
  await write("auth.sessionTtlHours", 12, at);
  const { auth: _auth, ...base } = harness.deps;
  const runtime = createAuthRuntime(base);
  const first = await runtime.get();
  expect(await runtime.get()).toBe(first);
  await write("auth.sessionTtlHours", 168, at);
  const second = await runtime.get();
  expect(second).not.toBe(first);
  await write("auth.sessionTtlHours", 24, new Date("2025-01-01T00:00:00.000Z"));
  expect(await runtime.get()).not.toBe(second);
  await harness.db
    .delete(instanceSettings)
    .where(inArray(instanceSettings.key, ["auth.passwordMinLength", "auth.sessionTtlHours"]));
});
