import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createApp } from "../app.ts";
import { requireCredential } from "./authz.ts";
import { loadConfig } from "./config.ts";
import type { Deps } from "./context.ts";
import { discoverRouteModules, ROUTE_MODULES } from "./routes.registry.ts";

const DISCOVERY_ROOT = new URL("./testdata/discovery/", import.meta.url);

function documentPaths(modules: Awaited<ReturnType<typeof discoverRouteModules>>) {
  const config = loadConfig({
    DATABASE_URL: "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey_test",
    MARQUEKEY_KEK: randomBytes(32).toString("base64"),
    MARQUEKEY_SESSION_SECRET: randomBytes(32).toString("hex"),
    MARQUEKEY_STORE_SECRET: randomBytes(32).toString("hex"),
    MARQUEKEY_PUBLIC_URL: "http://localhost",
  });
  const app = createApp({ config } as unknown as Deps, modules);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "registry", version: "0" } });
  return doc.paths ?? {};
}

test("a routes module inside a feature folder is registered without editing a central file", async () => {
  const modules = await discoverRouteModules(DISCOVERY_ROOT);
  expect(modules.map((module) => module.file)).toEqual([
    "gadgets/gadgets.routes.ts",
    "enterprise/gizmos/gizmos.routes.ts",
  ]);
  const paths = documentPaths(modules);
  expect(paths["/v1/gadgets"]?.get?.["x-auth-policy"]).toBe(requireCredential.name);
  expect(paths["/v1/gizmos"]?.get?.operationId).toBe("gizmos.list");
});

test("modules under infra are never registered as routes", async () => {
  const modules = await discoverRouteModules(DISCOVERY_ROOT);
  expect(modules.some((module) => module.file.startsWith("infra/"))).toBe(false);
});

test("the registry of the API is what discovery finds in its own feature folders", async () => {
  const discovered = await discoverRouteModules();
  expect(ROUTE_MODULES.map((module) => module.file)).toEqual(discovered.map((module) => module.file));
});
