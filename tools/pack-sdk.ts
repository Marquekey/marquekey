import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "./files.ts";

type ExportTarget = string | Record<string, string>;

export interface SourceManifest {
  name: string;
  license?: string;
  exports: Record<string, ExportTarget>;
  imports?: Record<string, ExportTarget>;
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
}

export const SDK_PACKAGES = ["packages/contracts", "packages/format", "packages/sdk-ts"] as const;

const REPOSITORY_URL = "git+https://github.com/marquekey/marquekey.git";

const RELATIVE_TS_SPECIFIER = /((?:from|import)\s*\(?\s*)(["'])(\.\.?\/[^"']+)\.tsx?\2/g;

function compiled(target: string, extension: ".js" | ".d.ts"): string {
  return target.replace(/^\.\/src\//, "./").replace(/\.ts$/, extension);
}

function publishedTarget(target: ExportTarget): Record<string, string> {
  const conditions = typeof target === "string" ? { default: target } : target;
  const fallback = conditions.default;
  if (fallback === undefined) {
    throw new Error(`an export without a default target: ${JSON.stringify(target)}`);
  }
  return {
    types: compiled(fallback, ".d.ts"),
    ...Object.fromEntries(Object.entries(conditions).map(([name, path]) => [name, compiled(path, ".js")])),
  };
}

function publishedTargets(targets: Record<string, ExportTarget>): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(targets).map(([entry, target]) => [entry, publishedTarget(target)]));
}

function publishedDependencies(dependencies: Record<string, string>, version: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, range]) => [name, range.startsWith("workspace:") ? version : range]),
  );
}

export function publishedManifest(source: SourceManifest, version: string, directory: string) {
  return {
    name: source.name,
    version,
    ...(source.license === undefined ? {} : { license: source.license }),
    type: "module",
    repository: { type: "git", url: REPOSITORY_URL, directory },
    exports: publishedTargets(source.exports),
    ...(source.imports === undefined ? {} : { imports: publishedTargets(source.imports) }),
    ...(source.engines === undefined ? {} : { engines: source.engines }),
    dependencies: publishedDependencies(source.dependencies ?? {}, version),
    ...(source.peerDependencies === undefined
      ? {}
      : { peerDependencies: source.peerDependencies, peerDependenciesMeta: source.peerDependenciesMeta }),
  };
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function rewriteDeclarations(dist: string): Promise<void> {
  for (const file of await filesUnder(dist)) {
    if (file.endsWith(".d.ts")) {
      const text = await readFile(file, "utf8");
      await writeFile(file, text.replace(RELATIVE_TS_SPECIFIER, "$1$2$3.js$2"));
    }
  }
}

async function copyIfPresent(from: string, to: string): Promise<boolean> {
  try {
    await cp(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

const SEE_LICENSE_IN = /^SEE LICENSE IN (.+)$/;

async function copyDeclaredLicense(license: string | undefined, dir: string, root: string, dist: string) {
  const file = license?.match(SEE_LICENSE_IN)?.[1];
  if (file === undefined) {
    return;
  }
  if (existsSync(join(dist, file)) || (await copyIfPresent(join(dir, file), join(dist, file)))) {
    return;
  }
  if (!(await copyIfPresent(join(root, file), join(dist, file)))) {
    throw new Error(`${dir} declares "${license}" and ${file} exists neither in the package nor in the repository`);
  }
}

async function buildPackage(dir: string, version: string, root: string): Promise<string> {
  const dist = join(dir, "dist");
  await rm(dist, { recursive: true, force: true });
  const tsc = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
  execFileSync(process.execPath, [tsc, "-p", join(dir, "tsconfig.build.json")], { stdio: "inherit" });
  await rewriteDeclarations(dist);
  const source = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as SourceManifest;
  const manifest = publishedManifest(source, version, relative(root, dir));
  await writeFile(join(dist, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await copyIfPresent(join(dir, "README.md"), join(dist, "README.md"));
  if (!(await copyIfPresent(join(dir, "src/LICENSE"), join(dist, "LICENSE")))) {
    await copyIfPresent(join(dir, "LICENSE"), join(dist, "LICENSE"));
  }
  await copyDeclaredLicense(source.license, dir, root, dist);
  return dist;
}

export async function buildSdkPackages(version: string, root = repositoryRoot()): Promise<string[]> {
  const built: string[] = [];
  for (const dir of SDK_PACKAGES) {
    built.push(await buildPackage(join(root, dir), version, root));
  }
  return built;
}

export async function packSdk(outDir: string, root = repositoryRoot(), version?: string): Promise<string[]> {
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const destination = resolve(outDir);
  await mkdir(destination, { recursive: true });
  const tarballs: string[] = [];
  for (const dist of await buildSdkPackages(version ?? `0.0.0-${sha}`, root)) {
    const output = execFileSync("npm", ["pack", "--json", "--pack-destination", destination], {
      cwd: dist,
      encoding: "utf8",
    });
    const [packed] = JSON.parse(output) as { filename: string }[];
    if (packed === undefined) {
      throw new Error(`npm pack did not pack ${dist}`);
    }
    tarballs.push(join(destination, packed.filename));
  }
  return tarballs;
}

if (import.meta.main) {
  const outDir = process.argv[2];
  const flag = process.argv.indexOf("--version");
  const version = flag === -1 ? undefined : process.argv[flag + 1];
  if (outDir === undefined || outDir.startsWith("--") || (flag !== -1 && version === undefined)) {
    console.error("usage: bun tools/pack-sdk.ts <out-dir> [--version X.Y.Z]");
    process.exit(2);
  }
  for (const tarball of await packSdk(outDir, repositoryRoot(), version)) {
    console.log(tarball);
  }
}
