import { spawnSync } from "node:child_process";
import { featureOfRoute } from "../src/infra/routes.ts";

const SHARED = ["src/layout", "src/infra", "package.json"];

const FEATURES: Record<string, readonly string[]> = {
  "": ["src/home", "src/builder", "src/revenue", "src/lifecycle", "src/sponsor"],
  sponsors: ["src/sponsor"],
  "built-with": ["src/built-with"],
  "404": ["src/not-found"],
};

export function routeOf(path: string): string {
  return path.replace(/^\/(es|pt-br)(?=\/|$)/, "").replace(/^\//, "");
}

export function sourcesFor(path: string): string[] {
  const route = routeOf(path);
  const page = route === "" ? "index" : route;
  const locale = /^\/(es|pt-br)(?=\/|$)/.exec(path)?.[1];
  const feature = featureOfRoute(route);
  const own = feature === undefined || FEATURES[route] !== undefined ? [] : [`src/${feature}`];
  return [
    ...SHARED,
    ...(FEATURES[route] ?? []),
    ...own,
    "src/pages/[...path].astro",
    `src/pages/${page}.astro`,
    ...(locale ? [`src/pages/${locale}/${page}.astro`] : []),
  ];
}

export function lastModified(sources: readonly string[], cwd: string): string | null {
  const result = spawnSync("git", ["log", "-1", "--format=%cs", "--", ...sources], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    return null;
  }
  const date = result.stdout.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}
