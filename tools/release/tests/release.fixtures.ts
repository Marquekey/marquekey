import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export interface Fixture {
  dir: string;
  bin: string;
  cleanup: () => void;
}

export function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "marquekey-release-test-"));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  return { dir, bin, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function write(root: string, files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
}

export function executable(bin: string, name: string, body: string): void {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function toolDirectory(name: string): string {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  if (found === "") {
    throw new Error(`${name} is needed by the release tests`);
  }
  return dirname(found);
}

export function basePath(): string {
  return [...new Set([toolDirectory("git"), toolDirectory("bun"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(
    delimiter,
  );
}
