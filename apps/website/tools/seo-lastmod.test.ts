import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastModified, routeOf, sourcesFor } from "./seo-lastmod";

function git(cwd: string, date: string, ...args: string[]) {
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t.t", "-c", "commit.gpgsign=false", ...args],
    { cwd, env, encoding: "utf8" },
  );
  expect(result.status).toBe(0);
}

test("lastmod is the date of the last commit that touched the page sources", () => {
  const root = mkdtempSync(join(tmpdir(), "lastmod-"));
  git(root, "2026-01-01T12:00:00Z", "init", "-q");
  mkdirSync(join(root, "src/home"), { recursive: true });
  mkdirSync(join(root, "src/sponsor"), { recursive: true });
  writeFileSync(join(root, "src/home/a.ts"), "1");
  writeFileSync(join(root, "src/sponsor/b.ts"), "1");
  git(root, "2026-01-01T12:00:00Z", "add", ".");
  git(root, "2026-01-01T12:00:00Z", "commit", "-q", "-m", "one");
  writeFileSync(join(root, "src/sponsor/b.ts"), "2");
  git(root, "2026-03-05T12:00:00Z", "commit", "-q", "-am", "two");
  expect(lastModified(["src/home"], root)).toBe("2026-01-01");
  expect(lastModified(["src/sponsor"], root)).toBe("2026-03-05");
  expect(lastModified(["src/home", "src/sponsor"], root)).toBe("2026-03-05");
  expect(lastModified(["src/none"], root)).toBeNull();
});

test("lastmod is null outside a git repository", () => {
  expect(lastModified(["src"], mkdtempSync(join(tmpdir(), "nogit-")))).toBeNull();
});

test("every page maps to its own feature folder and its locale page", () => {
  expect(routeOf("/pt-br/sponsors")).toBe("sponsors");
  expect(routeOf("/")).toBe("");
  expect(sourcesFor("/")).toContain("src/home");
  expect(sourcesFor("/")).toContain("src/pages/index.astro");
  expect(sourcesFor("/es/sponsors")).toEqual(
    expect.arrayContaining(["src/sponsor", "src/pages/sponsors.astro", "src/pages/es/sponsors.astro"]),
  );
  expect(sourcesFor("/es")).toContain("src/pages/es/index.astro");
});
