import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

const LICENSE_FILE = /^((licen[cs]e|copying)([.-].*)?|[a-z0-9]+-licen[cs]e(\.(md|txt))?)$/i;
const BUNDLED_DEV_DEPENDENCIES = ["tailwindcss", "vite"];
const MARKDOWN_SPECIAL = /[\\`*_[\]()<>|#!&~{}]/g;
const WORKSPACE_SCOPE = "@marquekey/";

const PackageJsonSchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  license: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

interface ThirdPartyPackage {
  name: string;
  version: string;
  license: string;
  text: string | null;
}

function markdownText(value: string): string {
  return value.replace(/\s+/g, " ").replace(MARKDOWN_SPECIAL, "\\$&");
}

async function readLicenseTexts(dir: string): Promise<string | null> {
  const licenseFiles = (await readdir(dir)).filter((file) => LICENSE_FILE.test(file)).sort();
  const licenseTexts = await Promise.all(
    licenseFiles.map(async (file) => (await readFile(join(dir, file), "utf8")).trim()),
  );
  return licenseTexts.join("\n\n") || null;
}

async function readManifest(dir: string) {
  return PackageJsonSchema.parse(JSON.parse(await readFile(join(dir, "package.json"), "utf8")));
}

async function npmPackages(appsDir: string) {
  const apps = (await readdir(appsDir)).filter((app) => existsSync(join(appsDir, app, "package.json")));
  const pending: { name: string; fromDir: string }[] = [];
  for (const app of apps) {
    const dir = join(appsDir, app);
    const manifest = await readManifest(dir);
    const bundled = Object.entries(manifest.devDependencies ?? {})
      .filter(([name, range]) => BUNDLED_DEV_DEPENDENCIES.includes(name) || range.startsWith("workspace:"))
      .map(([name]) => name);
    for (const name of [...Object.keys(manifest.dependencies ?? {}), ...bundled]) {
      pending.push({ name, fromDir: dir });
    }
  }
  const packages = new Map<string, ThirdPartyPackage>();
  const visited = new Set<string>();
  for (let next = pending.pop(); next; next = pending.pop()) {
    let linked: string | undefined;
    for (let dir = next.fromDir; !linked && dirname(dir) !== dir; dir = dirname(dir)) {
      const candidate = join(dir, "node_modules", next.name);
      linked = existsSync(join(candidate, "package.json")) ? candidate : undefined;
    }
    if (!linked) {
      throw new Error(`cannot find the package ${next.name} from ${next.fromDir}`);
    }
    const dir = await realpath(linked);
    if (visited.has(dir)) {
      continue;
    }
    visited.add(dir);
    const manifest = await readManifest(dir);
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      pending.push({ name, fromDir: dir });
    }
    if (manifest.name.startsWith(WORKSPACE_SCOPE)) {
      continue;
    }
    const version = manifest.version ?? "unknown";
    packages.set(`${manifest.name}@${version}`, {
      name: manifest.name,
      version,
      license: manifest.license ?? "see the license text",
      text: await readLicenseTexts(dir),
    });
  }
  return packages;
}

async function goPackages(repoRoot: string) {
  const packages = new Map<string, ThirdPartyPackage>();
  const goDir = join(repoRoot, "apps", "cli");
  if (!existsSync(join(goDir, "go.mod"))) {
    return packages;
  }
  const go = (args: string[]) => execFileSync("go", args, { cwd: goDir, encoding: "utf8" }).trim();
  const goVersion = go(["env", "GOVERSION"]).replace(/^go/, "");
  packages.set(`go@${goVersion}`, {
    name: "Go standard library and runtime",
    version: goVersion,
    license: "BSD-3-Clause",
    text: (await readFile(join(go(["env", "GOROOT"]), "LICENSE"), "utf8")).trim(),
  });
  const modules = [
    ...new Set(
      go([
        "list",
        "-deps",
        "-f",
        "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}",
        "./cmd/...",
      ]).split("\n"),
    ),
  ].filter(Boolean);
  for (const line of modules) {
    const [name = "", version = "", dir = ""] = line.split(" ");
    packages.set(`${name}@${version}`, {
      name,
      version,
      license: "see the license text",
      text: await readLicenseTexts(dir),
    });
  }
  return packages;
}

export async function thirdPartyLicensesPage(options: { repoRoot: string }): Promise<string> {
  const packages = new Map([
    ...(await npmPackages(join(options.repoRoot, "apps"))),
    ...(await goPackages(options.repoRoot)),
  ]);
  const sorted = [...packages.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  const texts = sorted.map((item) => {
    const text = item.text ?? `The package includes no license file. Its license is ${item.license}.`;
    const fence = "`".repeat(Math.max(2, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length)) + 1);
    return `**${markdownText(item.name)} ${markdownText(item.version)}**\n\n${fence}text\n${text}\n${fence}`;
  });
  return [
    "---",
    "title: Third-party licenses",
    "description: The licenses of the open source software that Marquekey includes.",
    "---",
    "",
    "## Packages",
    "",
    "Marquekey includes these open source packages.",
    "",
    "| Package | Version | License |",
    "|---|---|---|",
    ...sorted.map(
      (item) => `| ${markdownText(item.name)} | ${markdownText(item.version)} | ${markdownText(item.license)} |`,
    ),
    "",
    "## License texts",
    "",
    texts.join("\n\n"),
    "",
  ].join("\n");
}
