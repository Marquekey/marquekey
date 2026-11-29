import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";

export const ALLOWED_LICENSES = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Apache-2.0",
  "MPL-2.0",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "OFL-1.1",
  "CC-BY-4.0",
]);

const FORBIDDEN = /(^|[^L])GPL|AGPL|SSPL/i;
const LICENSE_FILE = /^(LICEN[CS]E|COPYING)([-_][A-Za-z0-9]+)?(\.(md|txt|rst|markdown))?$/i;

export interface Dependency {
  ecosystem: "npm" | "go";
  name: string;
  version: string;
  license: string;
}

export interface LicenseProblem {
  dependency: Dependency;
  reason: "forbidden" | "not allowed" | "unknown";
}

function tokenize(expression: string): string[] {
  return expression.replace(/\(/g, " ( ").replace(/\)/g, " ) ").trim().split(/\s+/).filter(Boolean);
}

export function isAllowedExpression(expression: string): boolean {
  const tokens = tokenize(expression);
  let position = 0;
  const peek = () => tokens[position];
  const factor = (): boolean => {
    const token = tokens[position++];
    if (token === "(") {
      const value = disjunction();
      if (tokens[position++] !== ")") {
        throw new Error(`unbalanced license expression: ${expression}`);
      }
      return value;
    }
    if (token === undefined || token === ")" || /^(AND|OR|WITH)$/i.test(token)) {
      throw new Error(`malformed license expression: ${expression}`);
    }
    if (peek()?.toUpperCase() === "WITH") {
      position += 2;
    }
    return ALLOWED_LICENSES.has(token.replace(/\+$/, ""));
  };
  const conjunction = (): boolean => {
    let value = factor();
    while (peek()?.toUpperCase() === "AND") {
      position++;
      value = factor() && value;
    }
    return value;
  };
  const disjunction = (): boolean => {
    let value = conjunction();
    while (peek()?.toUpperCase() === "OR") {
      position++;
      value = conjunction() || value;
    }
    return value;
  };
  const value = disjunction();
  if (position !== tokens.length) {
    throw new Error(`malformed license expression: ${expression}`);
  }
  return value;
}

export function classifyLicenseText(text: string): string | undefined {
  const flat = text.replace(/\s+/g, " ");
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(flat)) {
    return "AGPL";
  }
  if (/GNU LESSER GENERAL PUBLIC LICENSE|GNU LIBRARY GENERAL PUBLIC LICENSE/i.test(flat)) {
    return "LGPL";
  }
  if (/GNU GENERAL PUBLIC LICENSE/i.test(flat)) {
    return "GPL";
  }
  if (/Server Side Public License/i.test(flat)) {
    return "SSPL";
  }
  if (/Mozilla Public License,? [Vv]ersion 2\.0/.test(flat)) {
    return "MPL-2.0";
  }
  if (/Apache License,? Version 2\.0/i.test(flat)) {
    return "Apache-2.0";
  }
  if (/Permission is hereby granted, free of charge/i.test(flat)) {
    return "MIT";
  }
  if (/Redistribution and use in source and binary forms/i.test(flat)) {
    return /Neither the name/i.test(flat) ? "BSD-3-Clause" : "BSD-2-Clause";
  }
  if (/Permission to use, copy, modify, and(\/or)? distribute this software for any purpose/i.test(flat)) {
    return "ISC";
  }
  if (/This is free and unencumbered software released into the public domain/i.test(flat)) {
    return "Unlicense";
  }
  if (/CC0 1\.0 Universal/i.test(flat)) {
    return "CC0-1.0";
  }
  return undefined;
}

function licenseFromFiles(dir: string): string | undefined {
  const files = readdirSync(dir).filter((name) => LICENSE_FILE.test(name));
  const found = files.map((name) => classifyLicenseText(readFileSync(join(dir, name), "utf8")));
  if (found.length === 0 || found.some((license) => license === undefined)) {
    return undefined;
  }
  return [...new Set(found)].join(" AND ");
}

function manifestLicense(manifest: Record<string, unknown>): string | undefined {
  const { license, licenses } = manifest;
  if (typeof license === "string") {
    return license;
  }
  if (typeof license === "object" && license !== null && "type" in license && typeof license.type === "string") {
    return license.type;
  }
  if (Array.isArray(licenses)) {
    const types = licenses.map((entry) => (typeof entry === "string" ? entry : entry?.type)).filter(Boolean);
    return types.length > 0 ? `(${types.join(" OR ")})` : undefined;
  }
  return undefined;
}

export function npmDependencies(root: string): Dependency[] {
  const seen = new Set<string>();
  const found: Dependency[] = [];
  const visitPackage = (dir: string) => {
    let real: string;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (seen.has(real)) {
      return;
    }
    seen.add(real);
    if (!real.split(sep).includes("node_modules")) {
      return;
    }
    const manifestPath = join(real, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      const name = typeof manifest.name === "string" ? manifest.name : real;
      const license = manifestLicense(manifest) ?? licenseFromFiles(real) ?? "UNKNOWN";
      found.push({ ecosystem: "npm", name, version: String(manifest.version ?? ""), license });
    }
    visitModules(join(real, "node_modules"));
  };
  const visitModules = (modules: string) => {
    if (!existsSync(modules)) {
      return;
    }
    for (const entry of readdirSync(modules)) {
      if (entry === ".bun") {
        for (const stored of readdirSync(join(modules, entry))) {
          visitModules(join(modules, entry, stored, "node_modules"));
        }
      } else if (entry.startsWith("@")) {
        for (const scoped of readdirSync(join(modules, entry))) {
          visitPackage(join(modules, entry, scoped));
        }
      } else if (!entry.startsWith(".")) {
        visitPackage(join(modules, entry));
      }
    }
  };
  const workspaces = [root, ...workspaceDirectories(root)];
  for (const dir of workspaces) {
    visitModules(join(dir, "node_modules"));
  }
  return found;
}

function workspaceDirectories(root: string): string[] {
  const manifestPath = join(root, "package.json");
  if (!existsSync(manifestPath)) {
    return [];
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { workspaces?: string[] };
  return (manifest.workspaces ?? []).flatMap((pattern) => {
    if (!pattern.endsWith("/*")) {
      return [join(root, pattern)];
    }
    const parent = join(root, pattern.slice(0, -2));
    return existsSync(parent) ? readdirSync(parent).map((child) => join(parent, child)) : [];
  });
}

export function goModules(root: string): string[] {
  const work = join(root, "go.work");
  if (!existsSync(work)) {
    return existsSync(join(root, "go.mod")) ? [root] : [];
  }
  const text = readFileSync(work, "utf8");
  const block = text.match(/use\s*\(([^)]*)\)/)?.[1] ?? "";
  const single = [...text.matchAll(/^use\s+([^\s(]\S*)\s*$/gm)].map((match) => match[1] ?? "");
  return [...block.split("\n").map((line) => line.trim()), ...single]
    .filter((line) => line !== "")
    .map((line) => join(root, line));
}

export function goDependencies(root: string): Dependency[] {
  const found = new Map<string, Dependency>();
  for (const module of goModules(root)) {
    const output = execFileSync(
      "go",
      [
        "list",
        "-deps",
        "-f",
        "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}",
        "./...",
      ],
      { cwd: module, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const line of output.split("\n").filter(Boolean)) {
      const [path = "", version = "", dir = ""] = line.split("\t");
      const key = `${path}@${version}`;
      if (!found.has(key)) {
        const license = dir !== "" && existsSync(dir) ? licenseFromFiles(dir) : undefined;
        found.set(key, { ecosystem: "go", name: path, version, license: license ?? "UNKNOWN" });
      }
    }
  }
  return [...found.values()];
}

export function parseExceptions(text: string): Map<string, string> {
  return new Map(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => {
        const [name = "", ...license] = line.split(/\s+/);
        return [name, license.join(" ")] as const;
      }),
  );
}

export function licenseProblems(dependencies: Dependency[], exceptions = new Map<string, string>()): LicenseProblem[] {
  const problems: LicenseProblem[] = [];
  for (const dependency of dependencies) {
    if (exceptions.get(dependency.name) === dependency.license) {
      continue;
    }
    if (dependency.license === "UNKNOWN") {
      problems.push({ dependency, reason: "unknown" });
      continue;
    }
    let allowed: boolean;
    try {
      allowed = isAllowedExpression(dependency.license);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      problems.push({ dependency, reason: FORBIDDEN.test(dependency.license) ? "forbidden" : "not allowed" });
    }
  }
  return problems;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { root: { type: "string" }, exceptions: { type: "string" } },
  });
  const root = values.root;
  if (root === undefined) {
    console.error("usage: bun tools/release/licenses.ts --root <installed checkout> [--exceptions <file>]");
    process.exit(2);
  }
  const exceptionsPath = values.exceptions ?? join(root, "tools/release/license-exceptions.txt");
  const exceptions = existsSync(exceptionsPath) ? parseExceptions(readFileSync(exceptionsPath, "utf8")) : new Map();
  const npm = npmDependencies(root);
  if (existsSync(join(root, "package.json")) && npm.length === 0) {
    console.error("licenses: no installed npm dependency found; run bun install first");
    process.exit(1);
  }
  let go: Dependency[];
  try {
    go = goDependencies(root);
  } catch (error) {
    console.error(`licenses: go list failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const problems = licenseProblems([...npm, ...go], exceptions);
  for (const { dependency, reason } of problems) {
    console.error(
      `licenses: ${dependency.ecosystem} ${dependency.name}@${dependency.version}: ${dependency.license} (${reason})`,
    );
  }
  if (problems.length > 0) {
    process.exit(1);
  }
  console.log(`licenses: ${npm.length} npm packages and ${go.length} Go modules with permissive licenses`);
}
