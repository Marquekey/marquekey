import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSourcePages } from "./build-content.ts";
import { collectPages, runSnippets, startDevServer } from "./run-snippets.ts";

test("the quickstarts have test blocks for every kind of app", async () => {
  const slugs = (await collectPages()).map((page) => page.slug);
  for (const slug of [
    "quickstarts/typescript",
    "quickstarts/hono",
    "quickstarts/express",
    "quickstarts/nextjs",
    "quickstarts/electron",
    "quickstarts/typescript-cli",
    "quickstarts/react",
    "quickstarts/go",
    "quickstarts/go-cli",
  ]) {
    assert.ok(slugs.includes(slug), slug);
  }
});

test("every test block of the docs runs against marquekey dev", { timeout: 600_000 }, async () => {
  const results = await runSnippets({});
  const failed = results.filter((result) => !result.ok);
  assert.deepEqual(
    failed.map((result) => `${result.slug} (${result.language})\n${result.output}`),
    [],
  );
  assert.ok(results.length > 0);
});

test("marquekey dev that never says ready or writes text before it fails within the deadline", async () => {
  const directory = mkdtempSync(join(tmpdir(), "fake-dev-"));
  const binary = join(directory, "fake");
  writeFileSync(binary, "#!/bin/sh\necho not json\nexec sleep 30\n");
  chmodSync(binary, 0o755);
  try {
    await assert.rejects(
      startDevServer(binary, directory, { readyTimeoutMs: 400, args: [] }),
      /was not ready after 400 ms/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a quickstart that runs marquekey without npx links to the install page", async () => {
  const pages = await readSourcePages(join(import.meta.dirname, "../content"));
  const problems = pages
    .filter(({ slug }) => slug.startsWith("quickstarts/"))
    .filter(({ source }) => /^marquekey [a-z]/m.test(source) && !source.includes("/cli/install-and-update"))
    .map(({ slug }) => slug);
  assert.deepEqual(problems, []);
});

test("every quickstart has a section that runs against marquekey dev", async () => {
  const pages = await readSourcePages(join(import.meta.dirname, "../content"));
  const missing = pages
    .filter(({ slug }) => slug.startsWith("quickstarts/") && slug !== "quickstarts/overview")
    .filter(({ source }) => !/^## .*marquekey dev/m.test(source))
    .map(({ slug }) => slug);
  assert.deepEqual(missing, []);
});
