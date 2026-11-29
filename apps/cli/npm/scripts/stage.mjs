import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL("..", import.meta.url));
const licenseFile = join(here, "..", "..", "..", "LICENSE.md");
const noticeFile = join(here, "..", "..", "..", "NOTICE");
const targets = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));

export function stage({ version, scope, name, dist, out, publishRegistry }) {
  const publishConfig = publishRegistry ? { registry: publishRegistry } : undefined;
  const launcher = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
  const dependencies = {};
  for (const target of targets) {
    const key = `${target.os}-${target.cpu}`;
    const platformName = `${scope}/cli-${key}`;
    const folder = join(out, `cli-${key}`);
    mkdirSync(join(folder, "bin"), { recursive: true });
    copyFileSync(join(dist, `${target.goos}-${target.goarch}`, "marquekey"), join(folder, "bin", "marquekey"));
    chmodSync(join(folder, "bin", "marquekey"), 0o755);
    copyFileSync(licenseFile, join(folder, "LICENSE.md"));
    copyFileSync(noticeFile, join(folder, "NOTICE"));
    writeFileSync(
      join(folder, "package.json"),
      `${JSON.stringify(
        {
          name: platformName,
          version,
          description: `Marquekey command line for ${key}`,
          license: launcher.license,
          os: [target.os],
          cpu: [target.cpu],
          files: ["bin", "NOTICE"],
          repository: launcher.repository,
          publishConfig,
        },
        null,
        2,
      )}\n`,
    );
    dependencies[platformName] = version;
  }
  const folder = join(out, "cli");
  mkdirSync(join(folder, "bin"), { recursive: true });
  copyFileSync(join(here, "bin", "marquekey.js"), join(folder, "bin", "marquekey.js"));
  chmodSync(join(folder, "bin", "marquekey.js"), 0o755);
  copyFileSync(licenseFile, join(folder, "LICENSE.md"));
  copyFileSync(noticeFile, join(folder, "NOTICE"));
  writeFileSync(
    join(folder, "package.json"),
    `${JSON.stringify({ ...launcher, name, version, publishConfig, optionalDependencies: dependencies }, null, 2)}\n`,
  );
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      name: { type: "string", default: "@marquekey/cli" },
      dist: { type: "string" },
      out: { type: "string" },
      "publish-registry": { type: "string" },
    },
  });
  if (!values.version || !values.dist || !values.out) {
    console.error(
      "usage: stage.mjs --version X.Y.Z --dist <dir with <os>-<arch>/marquekey> --out <dir> [--name <package>] [--publish-registry <url>]",
    );
    process.exit(2);
  }
  stage({
    version: values.version,
    scope: "@marquekey",
    name: values.name,
    dist: values.dist,
    out: values.out,
    publishRegistry: values["publish-registry"],
  });
}
