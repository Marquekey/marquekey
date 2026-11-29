import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFiles, repositoryRoot } from "./files.ts";

const BRAND_NAME = "marquekey";

export function filesWithBrandName(buildDir: string): string[] {
  return listFiles(buildDir)
    .filter((file) => !file.endsWith(".map"))
    .filter((file) => readFileSync(join(buildDir, file)).toString("latin1").toLowerCase().includes(BRAND_NAME));
}

export function buildAndScan(appName: string): { built: boolean; offenders: string[] } {
  const root = repositoryRoot();
  const outDir = mkdtempSync(join(tmpdir(), `whitelabel-${appName}-`));
  try {
    const built = spawnSync(
      "bun",
      ["run", "vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"],
      {
        cwd: join(root, "apps", appName),
        stdio: "inherit",
        env: { ...process.env, NODE_ENV: "production" },
      },
    );
    return built.status === 0
      ? { built: true, offenders: filesWithBrandName(outDir) }
      : { built: false, offenders: [] };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
