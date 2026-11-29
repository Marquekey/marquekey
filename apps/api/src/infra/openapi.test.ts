import { expect, test } from "bun:test";
import { SECRET_COLUMNS, type SecretColumns } from "@marquekey/db";
import { createApp } from "../app.ts";
import { AUTHZ_MATRIX, type AuthzMatrix } from "./authz.registry.ts";
import { POLICIES, PUBLIC, requireCredential } from "./authz.ts";
import { loadConfig } from "./config.ts";
import type { Deps } from "./context.ts";

const SECRET_NAME = /(private_?key|secret|token|password|^key$|licensekey|apikey|keyhash|_enc$)/i;
const SECRET_SUFFIX = /(_enc|Enc|_hash|Hash|_secret|Secret)$/;
const METHODS = ["get", "put", "post", "delete", "patch", "options", "head"] as const;
const POLICY = "x-auth-policy";

interface SchemaNode {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  allOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  additionalProperties?: SchemaNode | boolean;
}

interface Operation {
  [POLICY]?: unknown;
  operationId?: string;
  "x-secrets"?: string[];
  requestBody?: { content?: Record<string, { schema?: SchemaNode }> };
  responses?: Record<string, { content?: Record<string, { schema?: SchemaNode }> }>;
}

interface Document {
  paths?: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  components?: { schemas?: Record<string, SchemaNode> };
}

function operations(doc: Document) {
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const op = item[method];
      return op ? [{ where: `${method.toUpperCase()} ${path}`, op }] : [];
    }),
  );
}

function findOperationsWithoutPolicy(doc: Document): string[] {
  return operations(doc)
    .filter(({ op }) => !op[POLICY])
    .map(({ where }) => where);
}

const VENDOR_POLICIES = new Set(POLICIES.filter((policy) => policy.scope === "vendor").map((policy) => policy.name));

function findOperationsWithoutAuthzRow(doc: Document, matrix: AuthzMatrix): string[] {
  return operations(doc)
    .filter(({ op }) => typeof op[POLICY] === "string" && VENDOR_POLICIES.has(op[POLICY]))
    .filter(({ op }) => {
      const row = Object.hasOwn(matrix, op.operationId ?? "") ? matrix[op.operationId ?? ""] : undefined;
      return !row?.permission && !row?.scope;
    })
    .map(({ where }) => where);
}

function tolerantObjects(
  schema: SchemaNode | undefined,
  where: string,
  components: Record<string, SchemaNode>,
  seen: Set<string> = new Set(),
): string[] {
  if (!schema) {
    return [];
  }
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop() ?? "";
    return seen.has(name)
      ? []
      : tolerantObjects(components[name], `${where}>${name}`, components, new Set([...seen, name]));
  }
  const isObject = schema.properties !== undefined || schema.type === "object";
  const isMap = schema.properties === undefined && typeof schema.additionalProperties === "object";
  const own = isObject && !isMap && schema.additionalProperties !== false ? [where] : [];
  const fromProperties = Object.entries(schema.properties ?? {}).flatMap(([name, child]) =>
    tolerantObjects(child, `${where}.${name}`, components, seen),
  );
  const extra = typeof schema.additionalProperties === "object" ? [schema.additionalProperties] : [];
  const children = [schema.items, ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...extra];
  return [...own, ...fromProperties, ...children.flatMap((child) => tolerantObjects(child, where, components, seen))];
}

function findTolerantBodies(doc: Document): string[] {
  const components = doc.components?.schemas ?? {};
  return operations(doc)
    .filter(({ where }) => {
      const path = where.split(" ")[1] ?? "";
      return path.startsWith("/v1/") && !path.startsWith("/v1/instance/");
    })
    .flatMap(({ where, op }) =>
      Object.values(op.requestBody?.content ?? {}).flatMap((media) => tolerantObjects(media.schema, where, components)),
    );
}

function camelCase(column: string): string {
  return column.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
}

function registeredSecretNames(columns: SecretColumns): Set<string> {
  return new Set(Object.keys(columns).map((key) => camelCase(key.split(".").pop() ?? key)));
}

function isSecretName(name: string, registered: Set<string>): boolean {
  return registered.has(name) || SECRET_SUFFIX.test(name) || SECRET_NAME.test(name);
}

const CONTRACT_KEY_FIELDS = new Set([
  "GET /v1/public/products/{slug}/catalog",
  "GET /v1/meters",
  "POST /v1/meters",
  "GET /v1/meters/{id}",
  "PATCH /v1/meters/{id}",
  "POST /v1/meters/{id}/archive",
  "GET /v1/usage/alert-rules",
  "POST /v1/usage/alert-rules",
  "PATCH /v1/usage/alert-rules/{id}",
]);

function isContractKey(where: string, path: string): boolean {
  return CONTRACT_KEY_FIELDS.has(where) && path.endsWith(".key");
}

function findSecrets(
  schema: SchemaNode | undefined,
  where: string,
  components: Record<string, SchemaNode>,
  registered: Set<string>,
  seen: Set<string> = new Set(),
): string[] {
  if (!schema) {
    return [];
  }
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop() ?? "";
    const isSkipped = name.endsWith("OneTimeSecret") || seen.has(name);
    return isSkipped
      ? []
      : findSecrets(components[name], `${where}>${name}`, components, registered, new Set([...seen, name]));
  }
  const fromProperties = Object.entries(schema.properties ?? {}).flatMap(([name, child]) => [
    ...(isSecretName(name, registered) ? [`${where}.${name}`] : []),
    ...findSecrets(child, `${where}.${name}`, components, registered, seen),
  ]);
  const extra = typeof schema.additionalProperties === "object" ? [schema.additionalProperties] : [];
  const children = [schema.items, ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...extra];
  return [...fromProperties, ...children.flatMap((child) => findSecrets(child, where, components, registered, seen))];
}

function findResponseSecrets(doc: Document, columns: SecretColumns = SECRET_COLUMNS): string[] {
  const components = doc.components?.schemas ?? {};
  const registered = registeredSecretNames(columns);
  return operations(doc).flatMap(({ where, op }) =>
    Object.entries(op.responses ?? {}).flatMap(([status, response]) =>
      Object.values(response.content ?? {})
        .flatMap((media) => findSecrets(media.schema, `${where} ${status}`, components, registered))
        .filter((path) => !isContractKey(where, path)),
    ),
  );
}

function liveDocument(): Document {
  const config = loadConfig({
    DATABASE_URL: "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey",
    MARQUEKEY_KEK: Buffer.alloc(32, 1).toString("base64"),
    MARQUEKEY_SESSION_SECRET: "s".repeat(32),
    MARQUEKEY_STORE_SECRET: "t".repeat(32),
    MARQUEKEY_PUBLIC_URL: "http://localhost",
  });
  const app = createApp({ config } as unknown as Deps);
  return app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Marquekey", version: "0" } }) as Document;
}

test("routes-policy: an operation without x-auth-policy fails and every registered operation declares one", () => {
  const doc: Document = { paths: { "/v1/a": { get: { [POLICY]: "public" }, post: {} } } };
  expect(findOperationsWithoutPolicy(doc)).toEqual(["POST /v1/a"]);
  expect(findOperationsWithoutPolicy(liveDocument())).toEqual([]);
});

test("openapi-secrets: a secret field in a response fails, except in a one-time secret schema", () => {
  const content = (ref: string) => ({ "200": { content: { "application/json": { schema: { $ref: ref } } } } });
  const doc: Document = {
    paths: {
      "/v1/keys": { get: { responses: content("#/components/schemas/Key") } },
      "/v1/keys/new": { post: { responses: content("#/components/schemas/KeyOneTimeSecret") } },
    },
    components: {
      schemas: {
        Key: { properties: { id: {}, nested: { items: { properties: { apiKey: {} } } } } },
        KeyOneTimeSecret: { properties: { secret: {} } },
      },
    },
  };
  expect(findResponseSecrets(doc)).toEqual(["GET /v1/keys 200>Key.nested.apiKey"]);
  expect(findResponseSecrets(liveDocument())).toEqual([]);
});

test("openapi-secrets: a registered secret column in camelCase and any _enc, _hash or _secret name fail", () => {
  const response = (properties: Record<string, SchemaNode>) => ({
    "200": { content: { "application/json": { schema: { properties } } } },
  });
  const doc: Document = {
    paths: {
      "/v1/issuers": { get: { responses: response({ id: {}, privateKeyEnc: {} }) } },
      "/v1/invites": { get: { responses: response({ id: {}, codeHash: {} }) } },
      "/v1/hooks": { get: { responses: response({ id: {}, signingMaterial: {}, webhook_secret: {} }) } },
    },
  };
  expect(findResponseSecrets(doc, {})).toEqual([
    "GET /v1/issuers 200.privateKeyEnc",
    "GET /v1/invites 200.codeHash",
    "GET /v1/hooks 200.webhook_secret",
  ]);
  expect(findResponseSecrets(doc, { "webhooks.signing_material": "encrypted" })).toEqual([
    "GET /v1/issuers 200.privateKeyEnc",
    "GET /v1/invites 200.codeHash",
    "GET /v1/hooks 200.signingMaterial",
    "GET /v1/hooks 200.webhook_secret",
  ]);
});

test("routes-policy: a vendor operation without a row in its feature authz matrix fails", () => {
  const doc: Document = {
    paths: {
      "/v1/a": {
        get: { [POLICY]: PUBLIC.name, operationId: "a.get" },
        post: { [POLICY]: requireCredential.name, operationId: "a.create" },
        put: { [POLICY]: requireCredential.name, operationId: "a.update" },
        delete: { [POLICY]: requireCredential.name, operationId: "toString" },
      },
    },
  };
  expect(findOperationsWithoutAuthzRow(doc, { "a.update": { scope: "a:write" } })).toEqual([
    "POST /v1/a",
    "DELETE /v1/a",
  ]);
  expect(findOperationsWithoutAuthzRow(liveDocument(), AUTHZ_MATRIX)).toEqual([]);
});

test("x-writes: every operation whose authz row writes to live publishes the marker and no other does", () => {
  const marked = operations(liveDocument())
    .filter(({ op }) => (op as Record<string, unknown>)["x-writes"] === "live")
    .map(({ op }) => op.operationId)
    .sort();
  const declared = Object.entries(AUTHZ_MATRIX)
    .filter(([, row]) => row.writes === "live")
    .map(([id]) => id)
    .sort();
  expect(declared).toContain("products.goLive");
  expect(marked).toEqual(declared);
});

function findWritesWithoutReach(doc: Document, matrix: AuthzMatrix): string[] {
  return operations(doc)
    .filter(({ op }) => typeof op[POLICY] === "string" && VENDOR_POLICIES.has(op[POLICY]))
    .filter(({ where, op }) => {
      const row = Object.hasOwn(matrix, op.operationId ?? "") ? matrix[op.operationId ?? ""] : undefined;
      const isWrite = !where.startsWith("GET ") && row?.access !== "read";
      return isWrite ? row?.writes === undefined : row?.writes !== undefined;
    })
    .map(({ where }) => where);
}

test("routes-policy: every vendor write declares whether it acts in live or only in its mode, and no read does", () => {
  const doc: Document = {
    paths: {
      "/v1/a": {
        get: { [POLICY]: requireCredential.name, operationId: "a.get" },
        post: { [POLICY]: requireCredential.name, operationId: "a.create" },
        put: { [POLICY]: requireCredential.name, operationId: "a.update" },
        delete: { [POLICY]: requireCredential.name, operationId: "a.delete" },
      },
      "/v1/a/quote": {
        post: { [POLICY]: requireCredential.name, operationId: "a.quote" },
      },
    },
  };
  expect(
    findWritesWithoutReach(doc, {
      "a.get": { scope: "a:read", writes: "mode" },
      "a.create": { scope: "a:write" },
      "a.update": { scope: "a:write", writes: "live" },
      "a.delete": { scope: "a:write", writes: "mode" },
      "a.quote": { scope: "a:read", access: "read" },
    }),
  ).toEqual(["GET /v1/a", "POST /v1/a"]);
  expect(findWritesWithoutReach(liveDocument(), AUTHZ_MATRIX)).toEqual([]);
});

test("strict bodies: every object of a /v1 request body outside /v1/instance/* rejects unknown fields", () => {
  const content = (schema: SchemaNode) => ({ content: { "application/json": { schema } } });
  const doc: Document = {
    paths: {
      "/v1/products": {
        post: {
          requestBody: content({
            properties: {
              limits: { type: "object", properties: { seats: {} } },
              labels: { type: "object", additionalProperties: { type: "string" } },
            },
            additionalProperties: false,
          }),
        },
      },
      "/v1/plans": { post: { requestBody: content({ $ref: "#/components/schemas/Plan" }) } },
      "/v1/instance/refresh": { post: { requestBody: content({ properties: { nonce: {} } }) } },
    },
    components: { schemas: { Plan: { properties: { name: {} } } } },
  };
  expect(findTolerantBodies(doc)).toEqual(["POST /v1/products.limits", "POST /v1/plans>Plan"]);
  expect(findTolerantBodies(liveDocument())).toEqual([]);
});

const OPERATION_SHAPE = /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/;

function findBadOperationIds(doc: Document): string[] {
  const seen = new Map<string, string>();
  return operations(doc).flatMap(({ where, op }) => {
    const id = op.operationId ?? "";
    const problems = OPERATION_SHAPE.test(id) ? [] : [`${where} has operationId "${id}"`];
    const twin = seen.get(id);
    seen.set(id, where);
    return twin ? [...problems, `${where} repeats the operationId ${id} of ${twin}`] : problems;
  });
}

const SCIM_ERROR_FORMAT = /^\w+ \/scim\//;

function findErrorsWithoutProblem(doc: Document): string[] {
  return operations(doc)
    .filter(({ where }) => !SCIM_ERROR_FORMAT.test(where))
    .flatMap(({ where, op }) =>
      Object.entries(op.responses ?? {})
        .filter(([status]) => Number(status) >= 400)
        .filter(([, response]) => {
          const media = Object.values(response.content ?? {});
          return media.length === 0 || media.some((item) => item.schema?.$ref !== "#/components/schemas/Problem");
        })
        .map(([status]) => `${where} ${status}`),
    );
}

function secretFieldNames(
  schema: SchemaNode | undefined,
  components: Record<string, SchemaNode>,
  registered: Set<string>,
  seen: Set<string> = new Set(),
): string[] {
  if (!schema) {
    return [];
  }
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop() ?? "";
    return seen.has(name) ? [] : secretFieldNames(components[name], components, registered, new Set([...seen, name]));
  }
  const isLeaf = (child: SchemaNode) => !child.$ref && !child.properties && child.type !== "object";
  const own = Object.entries(schema.properties ?? {}).flatMap(([name, child]) => [
    ...(isSecretName(name, registered) && isLeaf(child) ? [name] : []),
    ...secretFieldNames(child, components, registered, seen),
  ]);
  const children = [schema.items, ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  return [...own, ...children.flatMap((child) => secretFieldNames(child, components, registered, seen))];
}

function findUndeclaredSecrets(doc: Document, columns: SecretColumns = SECRET_COLUMNS): string[] {
  const components = doc.components?.schemas ?? {};
  const registered = registeredSecretNames(columns);
  return operations(doc).flatMap(({ where, op }) => {
    const declared = new Set(op["x-secrets"] ?? []);
    const media = [
      ...Object.values(op.requestBody?.content ?? {}),
      ...Object.values(op.responses ?? {}).flatMap((response) => Object.values(response.content ?? {})),
    ];
    const names = new Set(media.flatMap((item) => secretFieldNames(item.schema, components, registered)));
    return [...names]
      .filter((name) => !declared.has(name) && !isContractKey(where, `.${name}`))
      .map((name) => `${where} ${name}`);
  });
}

test("operationId: a repeated or malformed operationId fails and the live document has none", () => {
  const doc: Document = {
    paths: {
      "/v1/a": { get: { operationId: "a.list" }, post: { operationId: "a.list" } },
      "/v1/b": { get: { operationId: "b_list" } },
    },
  };
  expect(findBadOperationIds(doc)).toEqual([
    "POST /v1/a repeats the operationId a.list of GET /v1/a",
    'GET /v1/b has operationId "b_list"',
  ]);
  expect(findBadOperationIds(liveDocument())).toEqual([]);
});

test("problem: an error response without the Problem schema fails and the live document has none", () => {
  const doc: Document = {
    paths: {
      "/v1/a": {
        get: {
          responses: {
            "200": { content: { "application/json": { schema: {} } } },
            "404": { content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } },
            "409": { content: { "application/json": { schema: {} } } },
          },
        },
      },
    },
  };
  expect(findErrorsWithoutProblem(doc)).toEqual(["GET /v1/a 409"]);
  expect(findErrorsWithoutProblem(liveDocument())).toEqual([]);
});

test("x-secrets: a secret field of a request or a one-time response not listed in x-secrets fails", () => {
  const doc: Document = {
    paths: {
      "/v1/keys": {
        post: {
          "x-secrets": ["secret"],
          requestBody: { content: { "application/json": { schema: { properties: { password: {} } } } } },
          responses: {
            "201": { content: { "application/json": { schema: { $ref: "#/components/schemas/KeyOneTimeSecret" } } } },
          },
        },
      },
    },
    components: { schemas: { KeyOneTimeSecret: { properties: { secret: {}, clientSecretEnc: {} } } } },
  };
  expect(findUndeclaredSecrets(doc)).toEqual(["POST /v1/keys password", "POST /v1/keys clientSecretEnc"]);
  expect(findUndeclaredSecrets(liveDocument())).toEqual([]);
});
