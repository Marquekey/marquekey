import type { App } from "./context.ts";
import { discoverExport } from "./discovery.ts";

export interface RouteModule {
  file: string;
  registerRoutes: (app: App) => void;
}

const SOURCE_ROOT = new URL("../", import.meta.url);

function isRegisterRoutes(value: unknown): value is RouteModule["registerRoutes"] {
  return typeof value === "function";
}

export async function discoverRouteModules(root: URL = SOURCE_ROOT): Promise<RouteModule[]> {
  const found = await discoverExport(root, ".routes.ts", "registerRoutes", isRegisterRoutes);
  return found.map(({ file, value }) => ({ file, registerRoutes: value }));
}

export const ROUTE_MODULES = await discoverRouteModules();
