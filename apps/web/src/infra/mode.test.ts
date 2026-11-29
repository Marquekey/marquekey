import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createModeStore, currentMode, modeStore, resetQueriesOnModeChange } from "./mode.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

test("starts in test mode when nothing is stored", () => {
  assert.equal(createModeStore(memoryStorage()).get(), "test");
});

test("keeps the mode chosen in the tab across reloads", () => {
  const storage = memoryStorage();
  createModeStore(storage).set("live");
  assert.equal(createModeStore(storage).get(), "live");
});

test("ignores a stored value that is not a mode", () => {
  assert.equal(createModeStore(memoryStorage({ mode: "staging" })).get(), "test");
});

test("keeps working when the storage is missing or throws", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  for (const storage of [null, broken]) {
    const store = createModeStore(storage);
    store.set("live");
    assert.equal(store.get(), "live");
  }
});

test("notifies subscribers only when the mode changes", () => {
  const store = createModeStore(memoryStorage());
  let calls = 0;
  const unsubscribe = store.subscribe(() => {
    calls += 1;
  });
  store.set("test");
  store.set("live");
  unsubscribe();
  store.set("test");
  assert.equal(calls, 1);
});

test("currentMode reads the mode of the shared store for the API client header", () => {
  modeStore.set("live");
  assert.equal(currentMode(), "live");
  modeStore.set("test");
  assert.equal(currentMode(), "test");
});

test("changing the mode asks again for every page except the session", async () => {
  const store = createModeStore(null);
  const client = new QueryClient();
  const asked: string[] = [];
  const home = new QueryObserver(client, {
    queryKey: ["home", "active"],
    queryFn: async () => {
      asked.push(store.get());
      return store.get();
    },
  });
  const me = new QueryObserver(client, { queryKey: ["me"], queryFn: async () => "me" });
  const stopHome = home.subscribe(() => {});
  const stopMe = me.subscribe(() => {});
  await home.refetch();
  await me.refetch();
  resetQueriesOnModeChange(store, client);
  store.set("live");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(asked.at(-1), "live");
  assert.equal(home.getCurrentResult().data, "live");
  assert.equal(me.getCurrentResult().data, "me");
  stopHome();
  stopMe();
});
