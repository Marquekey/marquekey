import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ManifestSchema, parseManifestText } from "./build-sdks.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CONTENT = join(REPO_ROOT, "apps/docs/content");
const REQUEST_GUIDES = [
  "sdks/list-your-sdk",
  "payments/sell-with-paddle-lemon-squeezy-polar",
  "downloads/gate-downloads",
  "downloads/auto-update",
  "downloads/registry-recipe",
  "guides/kms-and-hsm",
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const ROUTE_DEFINITION = /method:\s*"(get|post|put|patch|delete)",\s*path:\s*"([^"]+)"/g;
const ROUTE_MENTION = /`((?:(?:GET|POST|PUT|PATCH|DELETE)(?:`, `)?)*)\s*(\/v1\/[^`\s?]+)/g;
const REQUEST_BLOCK = /```json request (GET|POST|PUT|PATCH|DELETE) (\/v1\/\S+)\n([\s\S]*?)```/g;

const page = (slug: string) => readFileSync(join(CONTENT, `${slug}.md`), "utf8");

function contentPages(directory = CONTENT): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return contentPages(path);
    }
    return entry.name.endsWith(".md") ? [path.slice(CONTENT.length + 1, -".md".length)] : [];
  });
}

const GUIDES = contentPages();

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
  });
}

function definedRoutes(): Set<string> {
  const routes = new Set<string>();
  for (const file of sourceFiles(join(REPO_ROOT, "apps/api/src"))) {
    for (const [, method = "", path = ""] of readFileSync(file, "utf8").matchAll(ROUTE_DEFINITION)) {
      routes.add(`${method.toUpperCase()} ${path}`);
    }
  }
  const openApiPath = /OPENAPI_PATH = "([^"]+)"/.exec(
    readFileSync(join(REPO_ROOT, "apps/api/src/infra/openapi.ts"), "utf8"),
  );
  routes.add(`GET ${openApiPath?.[1]}`);
  return routes;
}

test("every route a docs page names is defined by the API", () => {
  const routes = definedRoutes();
  const paths = new Set([...routes].map((route) => route.split(" ")[1]));
  const problems: string[] = [];
  for (const slug of GUIDES) {
    for (const [, prefix = "", path = ""] of page(slug).matchAll(ROUTE_MENTION)) {
      const normalized = path.replace(/[.,;:]+$/, "");
      if (!paths.has(normalized)) {
        problems.push(`${slug}: ${normalized} is not a route`);
      }
      for (const method of METHODS.filter((candidate) => prefix.includes(candidate))) {
        if (!routes.has(`${method} ${normalized}`)) {
          problems.push(`${slug}: ${method} ${normalized} is not a route`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("the guides name routes at all", () => {
  const mentions = GUIDES.flatMap((slug) => [...page(slug).matchAll(ROUTE_MENTION)]);
  assert.ok(mentions.length >= 20);
});

type JsonSchema = Exclude<Parameters<typeof z.fromJSONSchema>[0], boolean>;

const openApi = JSON.parse(
  readFileSync(join(REPO_ROOT, "apps/cli/internal/api/openapi.json"), "utf8").replaceAll(
    "#/components/schemas/",
    "#/$defs/",
  ),
) as {
  paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: JsonSchema }> } }>>;
  components: { schemas: Record<string, JsonSchema> };
};

function validatorOf(schema: JsonSchema) {
  return z.fromJSONSchema({ ...schema, $defs: openApi.components.schemas });
}

test("every request body in the guides is accepted by the schema of its route", () => {
  let checked = 0;
  for (const slug of REQUEST_GUIDES) {
    for (const [, method = "", path = "", body = ""] of page(slug).matchAll(REQUEST_BLOCK)) {
      const operation = openApi.paths[path]?.[method.toLowerCase()];
      const schema = operation?.requestBody?.content["application/json"]?.schema;
      assert.ok(schema, `${slug}: ${method} ${path} has no JSON body in the OpenAPI`);
      const result = validatorOf(schema).safeParse(JSON.parse(body));
      assert.ok(result.success, `${slug}: ${method} ${path}: ${result.success ? "" : result.error.message}`);
      checked += 1;
    }
  }
  assert.equal(checked, 4);
});

test("the manifest example of List your SDK is a valid manifest", () => {
  const yaml = /```yaml\n([\s\S]*?)```/.exec(page("sdks/list-your-sdk"))?.[1] ?? "";
  const manifest = ManifestSchema.parse(parseManifestText(yaml));
  assert.equal(manifest.scope, "verify");
  assert.equal(manifest.id, "python-acme");
});

test("the access rule example of Gate downloads is accepted by the ArtifactAccess schema of the API", () => {
  const rules = [...page("downloads/gate-downloads").matchAll(/```json\n(\{ "states"[\s\S]*?)```/g)];
  assert.equal(rules.length, 1);
  const access = openApi.components.schemas.ArtifactAccess;
  assert.ok(access, "the OpenAPI has no ArtifactAccess schema");
  const rule = JSON.parse(rules[0]?.[1] ?? "") as Record<string, unknown>;
  const result = validatorOf(access).safeParse(rule);
  assert.ok(result.success, result.success ? "" : result.error.message);
  assert.deepEqual(Object.keys(rule).sort(), ["features", "includeTrials", "plans", "public", "states"]);
  assert.equal(validatorOf(access).safeParse({ ...rule, includeTrial: true }).success, false);
  assert.equal(validatorOf(access).safeParse({ ...rule, states: ["suspended"] }).success, false);
});
