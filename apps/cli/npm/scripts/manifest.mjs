import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL("..", import.meta.url));
const targets = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));

export function buildManifest({ version, minimumServerVersion, sums, previous }) {
  const files = {};
  for (const target of targets) {
    const asset = `marquekey_${version}_${target.goos}_${target.goarch}`;
    const sha256 = sums[asset];
    if (!sha256) {
      throw new Error(`missing the SHA-256 of ${asset}`);
    }
    files[`${target.goos}/${target.goarch}`] = { path: asset, sha256 };
  }
  const releases = (previous?.cli?.releases ?? []).filter((release) => release.version !== version);
  return { version, cli: { releases: [{ version, minimumServerVersion, files }, ...releases] } };
}

export function parseSums(text) {
  const sums = {};
  for (const line of text.split("\n")) {
    const match = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (match) {
      sums[match[2]] = match[1];
    }
  }
  return sums;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      "minimum-server-version": { type: "string" },
      sums: { type: "string" },
      previous: { type: "string" },
      out: { type: "string" },
    },
  });
  if (!values.version || !values["minimum-server-version"] || !values.sums || !values.out) {
    console.error(
      "usage: manifest.mjs --version X.Y.Z --minimum-server-version X.Y.Z --sums SHA256SUMS [--previous manifest.json] --out manifest.json",
    );
    process.exit(2);
  }
  const manifest = buildManifest({
    version: values.version,
    minimumServerVersion: values["minimum-server-version"],
    sums: parseSums(readFileSync(values.sums, "utf8")),
    previous: values.previous ? JSON.parse(readFileSync(values.previous, "utf8")) : undefined,
  });
  writeFileSync(values.out, `${JSON.stringify(manifest, null, 2)}\n`);
}
