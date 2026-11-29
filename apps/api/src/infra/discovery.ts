import { readdir } from "node:fs/promises";

const SHARED_FOLDER = "infra";
const ENTERPRISE_FOLDER = "enterprise";

export interface DiscoveredModule {
  file: string;
  exports: Record<string, unknown>;
}

async function subfolders(root: URL): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function featureFolders(root: URL): Promise<URL[]> {
  const names = (await subfolders(root)).filter((name) => name !== SHARED_FOLDER);
  const core = names.filter((name) => name !== ENTERPRISE_FOLDER).map((name) => new URL(`${name}/`, root));
  if (!names.includes(ENTERPRISE_FOLDER)) {
    return core;
  }
  const enterpriseRoot = new URL(`${ENTERPRISE_FOLDER}/`, root);
  return [...core, ...(await subfolders(enterpriseRoot)).map((name) => new URL(`${name}/`, enterpriseRoot))];
}

export async function discoverModules(root: URL, suffix: string): Promise<DiscoveredModule[]> {
  const modules: DiscoveredModule[] = [];
  for (const folder of await featureFolders(root)) {
    const files = (await readdir(folder)).filter((file) => file.endsWith(suffix)).sort();
    for (const file of files) {
      const url = new URL(file, folder);
      modules.push({ file: url.pathname.slice(root.pathname.length), exports: await import(url.href) });
    }
  }
  return modules;
}

export async function discoverExport<T>(
  root: URL,
  suffix: string,
  exportName: string,
  guard: (value: unknown) => value is T,
): Promise<{ file: string; value: T }[]> {
  const modules = await discoverModules(root, suffix);
  return modules.map(({ file, exports }) => {
    const value = exports[exportName];
    if (!guard(value)) {
      throw new Error(`${file} must export ${exportName} with the expected shape`);
    }
    return { file, value };
  });
}

export function memoizedDiscovery<T>(
  suffix: string,
  exportName: string,
  guard: (value: unknown) => value is readonly T[],
  idOf: (item: T) => string,
  root: URL = new URL("../", import.meta.url),
): () => Promise<readonly T[]> {
  let found: Promise<readonly T[]> | undefined;
  return () => {
    found ??= discoverExport(root, suffix, exportName, guard).then((modules) => {
      const items = modules.flatMap(({ value }) => [...value]);
      const ids = new Set<string>();
      for (const item of items) {
        const id = idOf(item);
        if (ids.has(id)) {
          throw new Error(`${exportName} declares ${id} twice`);
        }
        ids.add(id);
      }
      return items;
    });
    return found;
  };
}
