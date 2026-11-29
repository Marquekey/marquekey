#!/usr/bin/env node
const { spawnSync } = require("node:child_process");

const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-arm64"];

function resolveBinary(platform, arch, resolve) {
  const key = `${platform}-${arch}`;
  if (!PLATFORMS.includes(key)) {
    return { error: `marquekey has no binary for ${key}. Supported platforms: ${PLATFORMS.join(", ")}.` };
  }
  const name = `@marquekey/cli-${key}`;
  try {
    return { path: resolve(`${name}/bin/marquekey`) };
  } catch {
    return {
      error: [
        `marquekey: the package ${name} is not installed.`,
        "Your package manager skipped the optional dependency of your platform (for example with --omit=optional or --no-optional).",
        `Reinstall without that flag, or install ${name} directly.`,
        "Another way: download the binary from https://github.com/marquekey/marquekey/releases (gh release download).",
      ].join("\n"),
    };
  }
}

function main() {
  const found = resolveBinary(process.platform, process.arch, require.resolve);
  if (found.error) {
    process.stderr.write(`${found.error}\n`);
    return 1;
  }
  const run = spawnSync(found.path, process.argv.slice(2), { stdio: "inherit" });
  if (run.error) {
    process.stderr.write(`marquekey: could not run ${found.path}: ${run.error.message}\n`);
    return 1;
  }
  if (run.signal) {
    process.kill(process.pid, run.signal);
    return 1;
  }
  return run.status;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { resolveBinary, PLATFORMS };
