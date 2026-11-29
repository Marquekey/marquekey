import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { buildContent, sourceHash } from "./build-content.ts";

const roots: string[] = [];
after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

const OVERVIEW = `---
title: Overview
description: What Marquekey does.
---

## Organize your work

Read the [setup](/guides/setup#create-the-owner).
`;

const SETUP = `---
title: Setup
description: Set up Marquekey.
---

## Create the owner

Install Docker first.

### Pick a password

Use a long one.
`;

function translated(source: string, body: string) {
  return `---\ntitle: Configuración\ndescription: Configura Marquekey.\nsource: ${source}\n---\n\n${body}`;
}

const SETUP_ES_BODY =
  "## Crear el propietario\n\nInstala Docker primero.\n\n### Elegir una contraseña\n\nUsa una larga.\n";

const BASE_FILES: Record<string, string> = {
  "docs/content/_nav.json": JSON.stringify([
    {
      title: "Start",
      pages: [
        "guides/overview",
        "guides/setup",
        "legal/third-party-licenses",
        "cli/reference",
        "errors/api-errors",
        "errors/sdk-errors",
        "errors/cli-errors",
      ],
    },
  ]),
  "docs/content/guides/overview.md": OVERVIEW,
  "docs/content/guides/setup.md": SETUP,
  "repo/apps/cli/internal/api/openapi.json": JSON.stringify({ openapi: "3.1.0", paths: {} }),
  "repo/packages/format/SPEC.md": "# Format\n\n## 1. Intro\n\nText.\n",
  "repo/packages/format/vectors/v1/index.json": JSON.stringify({
    version: "v1",
    vectors: [{ id: "valid/a", category: "valid" }],
  }),
  "docs/content/sdks/acme.yaml": [
    "id: acme",
    "name: Acme verifier",
    "language: python",
    "repository: https://github.com/acme/verify",
    "license: MIT",
    "maintainers: [acme]",
    "version: 1.0.0",
    `image: ghcr.io/acme/verify@sha256:${"a".repeat(64)}`,
    'command: ["verify"]',
    'dev_root_command: ["verify", "--dev-root"]',
    "scope: verify",
    "artifacts: false",
  ].join("\n"),
  "repo/apps/cli/commands.json": JSON.stringify({
    result: { globalFlags: [], commands: [], mcp: { tools: [], codes: [] } },
  }),
  "repo/packages/sdk-ts/package.json": JSON.stringify({ name: "@acme/sdk", exports: { ".": "./src/index.ts" } }),
  "repo/packages/sdk-ts/src/index.ts":
    "export function activate(key: string): Promise<boolean> {\n  return Promise.resolve(key !== '');\n}\n",
  "repo/packages/sdk-go/go.mod": "module example.test/sdk\n\ngo 1.22\n",
  "repo/packages/sdk-go/sdk.go": 'package sdk\n\nfunc Activate(key string) bool { return key != "" }\n',
};

async function build(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "build-content-"));
  roots.push(root);
  for (const [path, content] of Object.entries({ ...BASE_FILES, ...files })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return buildContent({ docsDir: join(root, "docs"), repoRoot: join(root, "repo") });
}

function page(files: Map<string, string>, path: string) {
  return JSON.parse(files.get(path) ?? "null");
}

const ES = "repo/packages/i18n/locales/es/docs";

test("a translated page is served in its language with the English anchors", async () => {
  const { files } = await build({ [`${ES}/guides/setup.md`]: translated(sourceHash(SETUP), SETUP_ES_BODY) });
  const spanish = page(files, "content/es/guides/setup.json");
  assert.equal(spanish.title, "Configuración");
  assert.match(spanish.html, /<h2 id="create-the-owner">Crear el propietario<\/h2>/);
  assert.equal(spanish.isStale, undefined);
  assert.equal(page(files, "content/en/guides/setup.json").title, "Setup");
});

test("a page without translation is served in English in the index and the content of the language", async () => {
  const { files } = await build({ [`${ES}/guides/setup.md`]: translated(sourceHash(SETUP), SETUP_ES_BODY) });
  const start = page(files, "content/es/nav.json").sections.find(
    (section: { title: string }) => section.title === "Start",
  );
  assert.deepEqual(start.pages[0], { slug: "guides/overview", title: "Overview", lang: "en" });
  assert.deepEqual(start.pages[1], { slug: "guides/setup", title: "Configuración", lang: "es" });
  assert.equal(page(files, "content/es/guides/overview.json").title, "Overview");
});

test("a translation with another source is marked as stale", async () => {
  const { files } = await build({ [`${ES}/guides/setup.md`]: translated("000000000000", SETUP_ES_BODY) });
  assert.equal(page(files, "content/es/guides/setup.json").isStale, true);
});

test("a translation with other headings fails the build with the list of differences", async () => {
  await assert.rejects(
    build({ [`${ES}/guides/setup.md`]: translated(sourceHash(SETUP), "## Crear el propietario\n") }),
    /1 headings, the English page has 2/,
  );
});

test("raw HTML in a page fails the build", async () => {
  await assert.rejects(
    build({ "docs/content/guides/overview.md": `${OVERVIEW}\n<script>alert(1)</script>\n` }),
    /raw HTML is not allowed/,
  );
});

test("the error pages list the codes of the catalogs", async () => {
  const { files } = await build({});
  assert.match(page(files, "content/en/errors/api-errors.json").html, /<code>license_suspended<\/code>/);
  assert.match(page(files, "content/en/errors/sdk-errors.json").html, /<code>instance_limit_reached<\/code>/);
  assert.match(page(files, "content/en/errors/cli-errors.json").html, /<code>credential_missing<\/code>/);
});

test("each code has its page, and the SDKs, spec and vectors pages are generated", async () => {
  const { files } = await build({});
  assert.match(page(files, "content/en/errors/mode_mismatch.json").html, /In the SDKs/);
  assert.ok(files.has("content/en/errors/server_status_suspended.json"));
  assert.match(page(files, "content/en/sdks.json").html, /Acme verifier/);
  assert.match(page(files, "content/en/format/spec.json").html, /id="1-intro"/);
  assert.match(page(files, "content/en/format/vectors.json").html, /1 vectors/);
});

test("the SDK references list the exported signatures of both SDKs", async () => {
  const { files } = await build({});
  const typescript = page(files, "content/en/reference/sdk-typescript.json");
  assert.match(typescript.html, /<h2 id="acme-sdk">@acme\/sdk<\/h2>/);
  assert.match(typescript.html, /export function activate\(key: string\): Promise&lt;boolean&gt;/);
  assert.doesNotMatch(typescript.html, /return Promise/);
  const go = page(files, "content/en/reference/sdk-go.json");
  assert.match(go.html, /func Activate\(key string\) bool/);
});

test("the MCP reference lists the tools with their parameters and the error codes", async () => {
  const mcp = {
    tools: [
      {
        name: "create_license",
        title: "Create license",
        description: "Creates a license.",
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        inputSchema: {
          properties: { customer: { type: "string", description: "Customer id." }, term: { enum: ["fixed", "trial"] } },
          required: ["customer"],
        },
      },
    ],
    codes: [{ code: "confirmation_expired", category: "conflict", kind: "error" }],
  };
  const { files } = await build({
    "repo/apps/cli/commands.json": JSON.stringify({ result: { globalFlags: [], commands: [], mcp } }),
  });
  const html = page(files, "content/en/mcp/reference.json").html;
  assert.match(html, /<h3 id="create-license">create_license<\/h3>/);
  assert.match(html, /<code>customer<\/code>/);
  assert.match(html, /<code>confirmation_expired<\/code>/);
});

test("a community manifest cannot add links or images to the SDKs page", async () => {
  const { files } = await build({
    "docs/content/sdks/acme.yaml": [
      "id: acme",
      "name: Evil](https://evil.example/phish) ![t](/favicon.svg) *x* _y_ ~z~ [Real",
      "language: python",
      "repository: https://github.com/acme/verify",
      "license: MIT",
      "maintainers: [acme]",
      "version: 1.0.0",
      `image: ghcr.io/acme/verify@sha256:${"a".repeat(64)}`,
      'command: ["verify"]',
      'dev_root_command: ["verify", "--dev-root"]',
      "scope: verify",
      "artifacts: false",
    ].join("\n"),
  });
  const html: string = page(files, "content/en/sdks.json").html;
  const row = html.split("\n").find((line) => line.includes("Evil")) ?? "";
  assert.deepEqual(
    [...row.matchAll(/<a href="([^"]*)"/g)].map((match) => match[1]),
    ["https://github.com/acme/verify"],
  );
  assert.doesNotMatch(row, /<img|<em>|<strong>|<del>/);
  assert.match(row, /Evil\]\(https:\/\/evil\.example\/phish\)/);
});

test("a link with a scheme other than https, http or mailto fails the build", async () => {
  for (const href of ["javascript:alert(1)", "data:text/html,x", "//evil.example/x", "vbscript:x"]) {
    await assert.rejects(
      build({ "docs/content/guides/overview.md": `${OVERVIEW}\nSee [this](${href}).\n` }),
      /links are only allowed to https, http, mailto, this site or an anchor/,
    );
  }
  await build({
    "docs/content/guides/overview.md": `${OVERVIEW}\n[a](https://x.example) [b](http://x.example) [c](mailto:a@x.example) [d](#top)\n`,
  });
});

test("each page and group title carries the language it is written in", async () => {
  const { files } = await build({ [`${ES}/guides/setup.md`]: translated(sourceHash(SETUP), SETUP_ES_BODY) });
  assert.equal(page(files, "content/es/guides/setup.json").lang, "es");
  assert.equal(page(files, "content/es/guides/overview.json").lang, "en");
  assert.equal(page(files, "content/pt-BR/guides/setup.json").lang, "en");
  assert.equal(page(files, "content/en/guides/setup.json").lang, "en");
  for (const section of page(files, "content/es/nav.json").sections) {
    assert.equal(section.lang, "en");
  }
});

test("the navigation and the search index are separate files", async () => {
  const { files } = await build({});
  assert.ok(!files.has("content/en/index.json"));
  const nav = page(files, "content/en/nav.json");
  const search = page(files, "content/en/search.json");
  assert.deepEqual(Object.keys(nav), ["sections"]);
  assert.deepEqual(Object.keys(search), ["pages"]);
  assert.ok(search.pages.length > 0);
  assert.ok((files.get("content/en/nav.json") ?? "").length < (files.get("content/en/search.json") ?? "").length);
});
