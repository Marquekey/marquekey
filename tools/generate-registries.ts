import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { listFiles, repositoryRoot } from "./files.ts";

const PLATFORM = "packages/platform/src";

export interface RegistryKind {
  suffix: string;
  file: string;
  exportName: string;
  entryType: string;
}

export const REGISTRY_KINDS: RegistryKind[] = [
  { suffix: "ids", file: "id-prefixes", exportName: "ID_PREFIXES", entryType: "IdPrefixEntry" },
  { suffix: "keys", file: "key-prefixes", exportName: "KEY_PREFIXES", entryType: "KeyPrefixEntry" },
  { suffix: "errors", file: "errors", exportName: "ERRORS", entryType: "ErrorEntry" },
  { suffix: "events", file: "events", exportName: "EVENTS", entryType: "EventEntry" },
  { suffix: "settings", file: "settings", exportName: "SETTINGS", entryType: "SettingEntry" },
  { suffix: "jobs", file: "jobs", exportName: "JOBS", entryType: "JobEntry" },
  { suffix: "scopes", file: "scopes", exportName: "SCOPES", entryType: "ScopeEntry" },
  { suffix: "permissions", file: "permissions", exportName: "PERMISSIONS", entryType: "PermissionEntry" },
  { suffix: "notices", file: "notices", exportName: "NOTICES", entryType: "NoticeEntry" },
  { suffix: "capabilities", file: "capabilities", exportName: "CAPABILITIES", entryType: "CapabilityEntry" },
];

const FEATURE_FILE = /^packages\/platform\/src\/([a-z][a-z0-9-]*)\/\1\.([a-z]+)\.ts$/;

const camel = (feature: string) => feature.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

export function compareSources(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const [x = "", y = ""] = [left[index], right[index]];
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return left.length - right.length;
}

export function renderRegistry(kind: RegistryKind, features: string[]): string {
  const sorted = [...features].sort();
  const imports = [
    { source: "./entries.ts", line: `import type { ${kind.entryType} } from "./entries.ts";` },
    ...sorted.map((feature) => {
      const source = `./${feature}/${feature}.${kind.suffix}.ts`;
      return { source, line: `import { ${kind.exportName} as ${camel(feature)} } from "${source}";` };
    }),
  ].sort((a, b) => compareSources(a.source, b.source));
  const body =
    sorted.length === 0
      ? `export const ${kind.exportName} = {} as const satisfies Record<string, ${kind.entryType}>;`
      : [
          `export const ${kind.exportName} = {`,
          ...sorted.map((feature) => `  ...${camel(feature)},`),
          `} as const satisfies Record<string, ${kind.entryType}>;`,
        ].join("\n");
  return `${imports.map((item) => item.line).join("\n")}\n\n${body}\n`;
}

export function featuresOfKind(files: string[], suffix: string): string[] {
  return files.flatMap((file) => {
    const match = FEATURE_FILE.exec(file);
    return match && match[2] === suffix ? [match[1] ?? ""] : [];
  });
}

export function renderAll(files: string[]): Record<string, string> {
  return Object.fromEntries(
    REGISTRY_KINDS.map((kind) => [
      `${PLATFORM}/${kind.file}.ts`,
      renderRegistry(kind, featuresOfKind(files, kind.suffix)),
    ]),
  );
}

export function staleRegistries(root: string): string[] {
  const files = listFiles(root, PLATFORM).filter((file) => !file.endsWith(".test.ts"));
  return Object.entries(renderAll(files)).flatMap(([path, content]) => {
    const full = join(root, path);
    return existsSync(full) && readFileSync(full, "utf8") === content ? [] : [path];
  });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: "string", default: repositoryRoot() } } });
  const files = listFiles(values.root, PLATFORM).filter((file) => !file.endsWith(".test.ts"));
  for (const [path, content] of Object.entries(renderAll(files))) {
    writeFileSync(join(values.root, path), content);
  }
  console.log(`generate-registries: wrote ${REGISTRY_KINDS.length} registries`);
}
