import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const sourceDir = join(root, "locales", "en");

function sourceCatalogs(): Map<string, string> {
  return new Map(
    readdirSync(sourceDir)
      .filter((name) => name.endsWith(".po"))
      .map((name) => [name, readFileSync(join(sourceDir, name), "utf8")]),
  );
}

const before = sourceCatalogs();
const cli = join(dirname(createRequire(import.meta.url).resolve("@lingui/cli/package.json")), "dist", "lingui.js");
const result = spawnSync(process.execPath, [cli, "extract", "--clean"], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
});
if (result.status !== 0) {
  console.error("check-extract: lingui extract failed");
  process.exit(1);
}
const after = sourceCatalogs();
const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
  (name) => before.get(name) !== after.get(name),
);
if (changed.length > 0) {
  console.error(
    `check-extract: the source catalogs are out of date (${changed.join(", ")}); run \`bun run --filter @marquekey/i18n extract\` and commit locales/`,
  );
  process.exit(1);
}
console.log("check-extract: the source catalogs match the code");
