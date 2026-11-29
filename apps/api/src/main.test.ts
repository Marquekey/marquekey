import { expect, test } from "bun:test";
import { parseRole, runsWorker, servesApi } from "./main.ts";

test("marquekey-server takes its role as the only argument", () => {
  expect(parseRole(["all"])).toBe("all");
  expect(parseRole(["api"])).toBe("api");
  expect(parseRole(["worker"])).toBe("worker");
  expect(parseRole([])).toBeNull();
  expect(parseRole(["web"])).toBeNull();
  expect(parseRole(["api", "worker"])).toBeNull();
});

test("all serves the API and runs the worker; api and worker split them", () => {
  expect([servesApi("all"), runsWorker("all")]).toEqual([true, true]);
  expect([servesApi("api"), runsWorker("api")]).toEqual([true, false]);
  expect([servesApi("worker"), runsWorker("worker")]).toEqual([false, true]);
});
