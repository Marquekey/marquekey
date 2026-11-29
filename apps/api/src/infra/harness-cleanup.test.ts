import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { withConnection } from "@marquekey/db/client";

const PROBE = fileURLToPath(new URL("./testdata/harness-cleanup/timeout.probe.ts", import.meta.url));
const BASE = process.env.DATABASE_URL ?? "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey_test";

test("the harnesses drop every database they created when their setup times out", async () => {
  const label = `cleanup_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const run = spawnSync(process.execPath, ["test", "--timeout", "200", PROBE], {
    encoding: "utf8",
    env: { ...process.env, MARQUEKEY_PROBE_LABEL: label },
  });
  expect(`${run.stdout}${run.stderr}`).toContain("timed out");
  const left = await withConnection(
    BASE,
    (admin) =>
      admin<{ name: string }[]>`select datname as name from pg_database where datname like ${`%\\_${label}\\_%`}`,
  );
  expect(left.map(({ name }) => name)).toEqual([]);
}, 60_000);
