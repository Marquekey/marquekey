import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildApiReference, POLICY_LABELS } from "./build-api.ts";

const DOCUMENT = {
  openapi: "3.1.0",
  paths: {
    "/v1/licenses/{id}/revoke": {
      post: {
        operationId: "licenses.revoke",
        "x-auth-policy": "requireCredential",
        "x-secrets": ["licenseKey"],
        description: "Revokes a license.",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", maxLength: 64 } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/RevokeInput" } } },
        },
        responses: {
          "200": {
            description: "OK",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Done" } } },
          },
          "404": { description: "Not found" },
        },
      },
    },
    "/v1/api-keys": {
      get: {
        operationId: "apiKeys.list",
        "x-auth-policy": "public",
        responses: { "200": { description: "OK" } },
      },
    },
  },
  components: {
    schemas: {
      RevokeInput: {
        type: "object",
        required: ["reason"],
        properties: { reason: { type: "string", enum: ["fraud", "refund"] } },
      },
      Done: { type: "object", properties: { ok: { type: "boolean" } } },
    },
  },
};

test("each operation becomes an endpoint of the page of its resource", () => {
  const reference = buildApiReference(DOCUMENT);
  assert.deepEqual(
    reference.pages.map((page) => [page.slug, page.title]),
    [
      ["api/api-keys", "API keys"],
      ["api/licenses", "Licenses"],
    ],
  );
  const licenses = reference.pages.find((page) => page.slug === "api/licenses");
  assert.match(licenses?.html ?? "", /<h2 id="post-v1-licenses-id-revoke">Revoke<\/h2>/);
  assert.match(licenses?.html ?? "", /<code>\/v1\/licenses\/\{id\}\/revoke<\/code>/);
  assert.match(licenses?.html ?? "", /<code>&quot;fraud&quot;<\/code>, <code>&quot;refund&quot;<\/code>/);
  assert.match(licenses?.html ?? "", /Secret fields:<\/strong> <code>licenseKey<\/code>/);
  assert.match(licenses?.html ?? "", /Revokes a license\./);
});

test("search entries keep the method and the anchor of each endpoint", () => {
  const entry = buildApiReference(DOCUMENT).entries.find((candidate) => candidate.slug === "api/licenses");
  assert.deepEqual(
    entry && { title: entry.title, method: entry.method, anchor: entry.anchor, description: entry.description },
    {
      title: "Licenses: revoke",
      method: "POST",
      anchor: "post-v1-licenses-id-revoke",
      description: "POST /v1/licenses/{id}/revoke",
    },
  );
});

test("an unknown authorization policy fails the build", () => {
  const document = structuredClone(DOCUMENT);
  document.paths["/v1/api-keys"].get["x-auth-policy"] = "requireNothing";
  assert.throws(() => buildApiReference(document), /requireNothing/);
});

test("the reference covers every operation of the OpenAPI of the build", () => {
  const file = fileURLToPath(new URL("../../cli/internal/api/openapi.json", import.meta.url));
  const openApi = JSON.parse(readFileSync(file, "utf8")) as { paths: Record<string, Record<string, unknown>> };
  const operations = Object.values(openApi.paths).reduce((total, item) => total + Object.keys(item).length, 0);
  const endpoints = buildApiReference(openApi).entries.length;
  assert.equal(endpoints, operations);
});

test("every policy built on requireCredential says that it takes an API key", () => {
  const source = fileURLToPath(new URL("../../api/src", import.meta.url));
  const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".policies.ts"),
  );
  const wrapping = files.flatMap((file) =>
    readFileSync(join(source, file), "utf8")
      .split(/: Policy = \{/)
      .slice(1)
      .filter((block) => block.includes("requireCredential.middleware"))
      .map((block) => /name: "([A-Za-z]+)"/.exec(block)?.[1] ?? ""),
  );
  assert.ok(wrapping.includes("requireVendorTeam"));
  assert.deepEqual(
    [...wrapping, "requireCredential"].filter((name) => !POLICY_LABELS[name]?.includes("API key")),
    [],
  );
});
