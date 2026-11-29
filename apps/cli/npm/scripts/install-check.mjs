import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const MANAGERS = {
  npm: (flags) => ["npm", ["install", "--no-audit", "--no-fund", ...flags]],
  pnpm: (flags) => ["pnpm", ["add", ...flags]],
  yarn: (flags) => ["yarn", ["add", ...flags]],
  bun: (flags) => ["bun", ["add", ...flags]],
};

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: process.platform === "win32", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function npmrc(registry, token, scope) {
  const host = registry.replace(/^https?:/, "");
  const lines = [`registry=${registry}`, `${host.replace(/\/$/, "")}/:_authToken=${token}`];
  if (scope) {
    lines.push(`${scope}:registry=${registry}`);
  }
  return `${lines.join("\n")}\n`;
}

function project(registry, token, scope) {
  const directory = mkdtempSync(join(tmpdir(), "marquekey-install-"));
  writeFileSync(join(directory, "package.json"), '{"name":"install-check","private":true}\n');
  writeFileSync(join(directory, ".npmrc"), npmrc(registry, token, scope));
  return directory;
}

function publishAll(directory, registry, token) {
  const home = mkdtempSync(join(tmpdir(), "marquekey-publish-"));
  const userconfig = join(home, ".npmrc");
  writeFileSync(userconfig, npmrc(registry, token));
  const names = readdirSync(directory).filter((name) => name.endsWith(".tgz"));
  const launcher = names.filter((name) => !/-(linux|darwin)-/.test(name));
  for (const name of [...names.filter((entry) => !launcher.includes(entry)), ...launcher]) {
    run("npm", [
      "publish",
      join(directory, name),
      "--registry",
      registry,
      "--userconfig",
      userconfig,
      "--access",
      "public",
    ]);
  }
}

function checkInstalls({ pkg, version, registry, token, scope }) {
  const expected = new RegExp(version.replace(/\./g, "\\."));
  for (const [manager, command] of Object.entries(MANAGERS)) {
    for (const flags of [[], ["--ignore-scripts"]]) {
      const directory = project(registry, token, scope);
      const [bin, args] = command([...flags, `${pkg}@${version}`]);
      run(bin, args, { cwd: directory });
      const launcher = join(directory, "node_modules", ...pkg.split("/"), "bin", "marquekey.js");
      const output = run(process.execPath, [launcher, "--version"], { cwd: directory });
      if (!expected.test(output)) {
        throw new Error(`${manager} ${flags.join(" ")}: unexpected version output "${output}"`);
      }
      console.log(`ok ${manager} ${flags.join(" ")} ${output}`);
    }
  }
  const directory = project(registry, token, scope);
  const output = run("npx", ["--yes", `${pkg}@${version}`, "--version"], { cwd: directory });
  if (!expected.test(output)) {
    throw new Error(`npx ${pkg}: unexpected version output "${output}"`);
  }
  console.log(`ok npx ${pkg} ${output}`);
}

const { values } = parseArgs({
  options: {
    package: { type: "string" },
    version: { type: "string" },
    registry: { type: "string" },
    token: { type: "string", default: "unused" },
    scope: { type: "string" },
    "publish-dir": { type: "string" },
  },
});
if (!values.package || !values.version || !values.registry) {
  console.error(
    "usage: install-check.mjs --package <name> --version X.Y.Z --registry <url> [--token T] [--scope @marquekey] [--publish-dir <folder of .tgz>]",
  );
  process.exit(2);
}
if (values["publish-dir"]) {
  mkdirSync(values["publish-dir"], { recursive: true });
  publishAll(values["publish-dir"], values.registry, values.token);
}
checkInstalls({
  pkg: values.package,
  version: values.version,
  registry: values.registry,
  token: values.token,
  scope: values.scope,
});
