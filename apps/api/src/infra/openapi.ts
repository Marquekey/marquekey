import { defineMessage } from "@marquekey/i18n";
import { ID_COMPLETIONS } from "./completions.registry.ts";
import type { App } from "./context.ts";

const API_TITLE = defineMessage("Marquekey API").message;

export const OPENAPI_PATH = "/v1/openapi.json";
export const OPENAPI_INFO = { openapi: "3.1.0", info: { title: API_TITLE, version: "1" } } as const;

export type Completion = string | string[];

export interface OpenApiSchema {
  $ref?: string;
  type?: string | string[];
  items?: OpenApiSchema;
  properties?: Record<string, OpenApiSchema & { "x-completion"?: Completion }>;
  allOf?: OpenApiSchema[];
  oneOf?: OpenApiSchema[];
  anyOf?: OpenApiSchema[];
}

export interface OpenApiParameter {
  name: string;
  in: string;
  "x-completion"?: Completion;
}

export interface CompletionSource {
  resource: string;
  value: string;
  label: string;
  description?: string;
  params: Record<string, Completion>;
}

export interface OpenApiOperation {
  operationId?: string;
  parameters?: OpenApiParameter[];
  requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
  responses?: Record<string, { content?: Record<string, { schema?: OpenApiSchema }> }>;
  "x-completion-source"?: CompletionSource;
  "x-secrets"?: string[];
  "x-auth-policy"?: string;
}

export interface OpenApiDocument {
  paths?: Record<string, Record<string, OpenApiOperation>>;
  components?: { schemas?: Record<string, OpenApiSchema> };
}

const LABEL_FIELDS = ["slug", "name", "host", "email", "id"];

function camelCase(text: string): string {
  return text.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function pathResource(path: string): string {
  const segments = path.split("/").slice(2);
  const end = segments.indexOf("{id}");
  return camelCase(segments.slice(0, end === -1 ? segments.length : end).join("-"));
}

export function resolveSchema(schemas: Record<string, OpenApiSchema>, schema: OpenApiSchema | undefined) {
  let current = schema ?? {};
  const seen = new Set<string>();
  while (current.$ref && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    current = schemas[current.$ref.split("/").pop() ?? ""] ?? {};
  }
  return current;
}

function fieldsOf(schemas: Record<string, OpenApiSchema>, schema: OpenApiSchema | undefined): string[] {
  const resolved = resolveSchema(schemas, schema);
  const nested = [...(resolved.allOf ?? []), ...(resolved.oneOf ?? []), ...(resolved.anyOf ?? [])];
  return [...Object.keys(resolved.properties ?? {}), ...nested.flatMap((part) => fieldsOf(schemas, part))];
}

function markParameters(
  path: string,
  operation: OpenApiOperation,
  named: Set<string>,
  idCompletions: Record<string, Completion>,
) {
  for (const parameter of operation.parameters ?? []) {
    const completion =
      parameter.name === "id" && parameter.in === "path" ? pathResource(path) : idCompletions[parameter.name];
    if (completion === undefined) {
      continue;
    }
    parameter["x-completion"] = completion;
    for (const resource of [completion].flat()) {
      named.add(resource);
    }
  }
}

function markBody(
  operation: OpenApiOperation,
  schemas: Record<string, OpenApiSchema>,
  idCompletions: Record<string, Completion>,
) {
  const body = resolveSchema(schemas, operation.requestBody?.content?.["application/json"]?.schema);
  for (const [field, property] of Object.entries(body.properties ?? {})) {
    const completion = idCompletions[field];
    if (completion !== undefined) {
      property["x-completion"] = completion;
    }
  }
}

function completionSource(
  operation: OpenApiOperation,
  schemas: Record<string, OpenApiSchema>,
  resource: string,
): CompletionSource {
  const response = resolveSchema(schemas, operation.responses?.["200"]?.content?.["application/json"]?.schema);
  const listed = response.type === "array" ? response.items : resolveSchema(schemas, response.properties?.data).items;
  const fields = fieldsOf(schemas, listed);
  const label = LABEL_FIELDS.find((field) => fields.includes(field)) ?? "id";
  const pathParameters = (operation.parameters ?? []).filter((parameter) => parameter.in === "path");
  return {
    resource,
    value: "id",
    label,
    ...(label !== "name" && fields.includes("name") ? { description: "name" } : {}),
    params: Object.fromEntries(
      pathParameters.map((parameter) => [parameter.name, parameter["x-completion"] ?? "none"]),
    ),
  };
}

export function addCompletions(document: OpenApiDocument, idCompletions: Record<string, Completion>): OpenApiDocument {
  const schemas = document.components?.schemas ?? {};
  const operations = Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    Object.values(item).map((operation) => ({ path, operation })),
  );
  const named = new Set<string>();
  for (const { path, operation } of operations) {
    markParameters(path, operation, named, idCompletions);
    markBody(operation, schemas, idCompletions);
  }
  for (const { operation } of operations) {
    const operationId = operation.operationId ?? "";
    const resource = operationId.replace(/\.list$/, "");
    if (resource !== operationId && named.has(resource)) {
      operation["x-completion-source"] = completionSource(operation, schemas, resource);
    }
  }
  return document;
}

const documents = new WeakMap<App, OpenApiDocument>();

export function openApiDocument(app: App): OpenApiDocument {
  const cached = documents.get(app);
  if (cached) {
    return cached;
  }
  const document = addCompletions(
    structuredClone(app.getOpenAPI31Document(OPENAPI_INFO)) as OpenApiDocument,
    ID_COMPLETIONS,
  );
  documents.set(app, document);
  return document;
}

export function registerOpenApi(app: App) {
  app.get(OPENAPI_PATH, (c) => c.json(openApiDocument(app)));
}
