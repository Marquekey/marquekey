import type { FunctionComponent } from "react";

export interface PageModule {
  route: string;
  Page: FunctionComponent;
  validateSearch?: (raw: Record<string, unknown>) => Record<string, unknown>;
}

export interface DiscoveredPage<M extends PageModule> {
  file: string;
  path: string;
  module: M;
}

export function collectPages<M extends PageModule>(modules: Record<string, M>): DiscoveredPage<M>[] {
  const seen = new Map<string, string>();
  return Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, module]) => {
      if (typeof module.route !== "string" || !module.route.startsWith("/")) {
        throw new Error(`${file}: \`route\` must be a path that starts with "/"`);
      }
      if (typeof module.Page !== "function") {
        throw new Error(`${file}: \`Page\` must be a component`);
      }
      const owner = seen.get(module.route);
      if (owner) {
        throw new Error(`${file}: route ${module.route} is already used by ${owner}`);
      }
      seen.set(module.route, file);
      return { file, path: module.route, module };
    });
}
