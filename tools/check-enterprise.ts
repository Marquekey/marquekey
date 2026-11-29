import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { listFiles, repositoryRoot } from "./files.ts";

const ENTIRE_FEATURES: Record<string, string[]> = {
  "apps/api/src": ["sso", "scim"],
  "apps/web/src": ["sso", "scim"],
};

export function findMisplacedEnterpriseFiles(files: string[]): string[] {
  return files.filter((file) => {
    if (!/\.(ts|tsx)$/.test(file)) {
      return false;
    }
    return Object.entries(ENTIRE_FEATURES).some(([source, features]) =>
      features.some((feature) => file.startsWith(`${source}/${feature}/`)),
    );
  });
}

export const APACHE_ONLY_ROOTS = [
  "packages/sdk-ts/",
  "packages/sdk-go/",
  "packages/sdk-py/",
  "packages/format/",
  "packages/contracts/",
  "apps/cli/",
];

const ENTERPRISE_SEGMENT = /(^|\/)enterprise(\/|$)/;
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|go|py)$/;
const IMPORT_SPECIFIER =
  /(?:from\s*|import\s*\(?\s*|require\(\s*)["'`]([^"'`]+)["'`]|^\s*(?:import\s+)?(?:[A-Za-z_.]+\s+)?"([^"]+)"\s*$|^\s*(?:from|import)\s+([A-Za-z_][\w.]*)/gm;

export function findEnterpriseInApacheOnlyPackages(sources: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (!APACHE_ONLY_ROOTS.some((root) => file.startsWith(root))) {
      continue;
    }
    if (ENTERPRISE_SEGMENT.test(file)) {
      found.push(`${file}: inside an enterprise folder`);
      continue;
    }
    if (!SOURCE_FILE.test(file)) {
      continue;
    }
    for (const match of source.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3]?.replaceAll(".", "/") ?? "";
      if (ENTERPRISE_SEGMENT.test(specifier)) {
        found.push(`${file}: imports ${specifier}`);
      }
    }
  }
  return found;
}

const ENTERPRISE_ROUTES_FILE = /^apps\/api\/src\/enterprise\/.+\.routes\.ts$/;

function closingParenthesis(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    const char = source.charAt(index);
    if (char === '"' || char === "'" || char === "`") {
      index++;
      while (source.charAt(index) !== char) {
        index += source.charAt(index) === "\\" ? 2 : 1;
      }
    } else if (char === "(" || char === "[" || char === "{") {
      depth++;
    } else if (char === ")" || char === "]" || char === "}") {
      depth--;
      if (depth === 0) {
        return index;
      }
    }
  }
  throw new Error("defineRoute is not closed");
}

export function findUngatedEnterpriseRoutes(sources: Record<string, string>): string[] {
  const ungated: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (!ENTERPRISE_ROUTES_FILE.test(file)) {
      continue;
    }
    for (const match of source.matchAll(/defineRoute\(/g)) {
      const open = match.index + "defineRoute".length;
      const call = source.slice(open, closingParenthesis(source, open) + 1);
      const operationId = call.match(/operationId:\s*["`]([^"`]+)["`]/)?.[1] ?? "(no literal operationId)";
      if (!/\bcapability:\s*["`][^"`]+["`]/.test(call)) {
        ungated.push(`${file}: ${operationId}`);
      }
    }
  }
  return ungated;
}

function trackedFiles(root: string): string[] {
  if (!existsSync(join(root, ".git"))) {
    return listFiles(root);
  }
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: "string", default: repositoryRoot() } } });
  const root = values.root;
  const files = trackedFiles(root);
  const misplaced = findMisplacedEnterpriseFiles(files);
  if (misplaced.length > 0) {
    console.error("These files belong in an enterprise/ folder (spec 07):");
    for (const file of misplaced) {
      console.error(`  ${file}`);
    }
    process.exit(1);
  }
  const apacheOnly = findEnterpriseInApacheOnlyPackages(
    Object.fromEntries(
      files
        .filter((file) => APACHE_ONLY_ROOTS.some((apacheRoot) => file.startsWith(apacheRoot)))
        .map((file) => [file, SOURCE_FILE.test(file) ? readFileSync(join(root, file), "utf8") : ""]),
    ),
  );
  if (apacheOnly.length > 0) {
    console.error(
      "The SDKs, the format, the contracts and the CLI are Apache only and hold no enterprise code (spec 04, 4.1):",
    );
    for (const entry of apacheOnly) {
      console.error(`  ${entry}`);
    }
    process.exit(1);
  }
  const sources = Object.fromEntries(
    files
      .filter((file) => ENTERPRISE_ROUTES_FILE.test(file))
      .map((file) => [file, readFileSync(join(root, file), "utf8")]),
  );
  const ungated = findUngatedEnterpriseRoutes(sources);
  if (ungated.length > 0) {
    console.error("These enterprise routes declare no literal capability in defineRoute (spec 01, 5.14):");
    for (const route of ungated) {
      console.error(`  ${route}`);
    }
    process.exit(1);
  }
}
