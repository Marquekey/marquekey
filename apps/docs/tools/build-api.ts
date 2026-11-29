import { z } from "zod";

export const API_INTRODUCTION = "api/introduction";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MAX_DEPTH = 6;
const TAG_SLUG = /^[a-z0-9-]+$/;
const OPERATION_ID = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;
const UPPERCASE_WORDS = new Set(["api"]);
export const POLICY_LABELS: Record<string, string> = {
  public: "No authentication",
  optionalSession: "No authentication, or a signed-in session",
  requireCredential: "An API key, a CLI session or a signed-in session",
  requireAnyCredential: "Any API key, CLI session or signed-in session",
  requireCookieSession: "A signed-in session of the dashboard (never an API key)",
  requireSession: "A signed-in session",
  requireWebSession: "A signed-in session of the dashboard (never a CLI session or an API key)",
  requirePendingSession: "A session that has not finished signing in",
  requireOperator: "A signed-in operator of the server",
  requireOperatorOrToken: "A signed-in operator of the server, or an instance token",
  requireVendorTeam: "An API key, a CLI session or a signed-in session of the vendor team (never a reseller)",
  requireProviderTeam: "An API key, a CLI session or a signed-in session of the vendor team (never a reseller)",
  requireInstanceSignature: "The signed request of a license instance",
  requireExchangeToken: "The exchange token of a reseller assignment",
};

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $ref?: string;
  format?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  default?: unknown;
  additionalProperties?: boolean | JsonSchema;
}

const JsonSchemaSchema: z.ZodType<JsonSchema> = z.lazy(() =>
  z.object({
    type: z.union([z.string(), z.array(z.string())]).optional(),
    properties: z.record(z.string(), JsonSchemaSchema).optional(),
    required: z.array(z.string()).optional(),
    items: JsonSchemaSchema.optional(),
    enum: z.array(z.unknown()).optional(),
    anyOf: z.array(JsonSchemaSchema).optional(),
    oneOf: z.array(JsonSchemaSchema).optional(),
    allOf: z.array(JsonSchemaSchema).optional(),
    $ref: z.string().optional(),
    format: z.string().optional(),
    description: z.string().optional(),
    minLength: z.number().optional(),
    maxLength: z.number().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    exclusiveMinimum: z.number().optional(),
    minItems: z.number().optional(),
    maxItems: z.number().optional(),
    pattern: z.string().optional(),
    default: z.unknown().optional(),
    additionalProperties: z.union([z.boolean(), JsonSchemaSchema]).optional(),
  }),
);

const ContentSchema = z.record(z.string(), z.object({ schema: JsonSchemaSchema.optional() }));

const OperationSchema = z.object({
  operationId: z.string().regex(OPERATION_ID),
  description: z.string().optional(),
  "x-auth-policy": z.string(),
  "x-secrets": z.array(z.string()).optional(),
  parameters: z
    .array(
      z.object({
        name: z.string(),
        in: z.enum(["path", "query", "header", "cookie"]),
        required: z.boolean().optional(),
        description: z.string().optional(),
        schema: JsonSchemaSchema.optional(),
      }),
    )
    .optional(),
  requestBody: z.object({ required: z.boolean().optional(), content: ContentSchema }).optional(),
  responses: z.record(z.string(), z.object({ description: z.string(), content: ContentSchema.optional() })),
});

const OpenApiSchema = z.object({
  paths: z.record(z.string(), z.partialRecord(z.enum(METHODS), OperationSchema)),
  components: z.object({ schemas: z.record(z.string(), JsonSchemaSchema).default({}) }).default({ schemas: {} }),
});

type Operation = z.infer<typeof OperationSchema>;

interface FieldRow {
  name: string;
  type: string;
  isRequired: boolean;
  notes: string;
}

export interface ApiReference {
  sections: { title: string; pages: string[] }[];
  pages: {
    slug: string;
    title: string;
    description: string;
    html: string;
    toc: { id: string; text: string; depth: number }[];
  }[];
  entries: {
    slug: string;
    title: string;
    description: string;
    headings: string[];
    text: string;
    anchor: string;
    method: string;
  }[];
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function code(text: string): string {
  return `<code>${escapeHtml(text)}</code>`;
}

function tagTitle(tag: string): string {
  const words = tag.split("-").map((word) => (UPPERCASE_WORDS.has(word) ? word.toUpperCase() : word));
  const [first = "", ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(" ");
}

function policyLabel(policy: string): string {
  const label = POLICY_LABELS[policy];
  if (!label) {
    throw new Error(`the OpenAPI document uses the authorization policy ${policy}, which has no label in build-api.ts`);
  }
  return label;
}

function kebab(word: string): string {
  return word.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function operationParts(operationId: string) {
  const [resource = "", action = ""] = operationId.split(".");
  return { tag: kebab(resource), action: kebab(action).replaceAll("-", " ") };
}

export function buildApiReference(document: unknown): ApiReference {
  const openApi = OpenApiSchema.parse(document);
  const components = openApi.components.schemas;

  function resolve(schema: JsonSchema, seen: ReadonlySet<string>): { schema: JsonSchema; seen: ReadonlySet<string> } {
    if (schema.$ref) {
      const name = schema.$ref.replace("#/components/schemas/", "");
      const target = components[name];
      if (!target) {
        throw new Error(`the OpenAPI document references ${schema.$ref}, which does not exist`);
      }
      return seen.has(name) ? { schema: { type: "object" }, seen } : resolve(target, new Set([...seen, name]));
    }
    if (!schema.allOf) {
      return { schema, seen };
    }
    const parts = schema.allOf.map((part) => resolve(part, seen).schema);
    return {
      schema: {
        ...schema,
        allOf: undefined,
        type: "object",
        properties: Object.assign({}, schema.properties, ...parts.map((part) => part.properties ?? {})),
        required: [...(schema.required ?? []), ...parts.flatMap((part) => part.required ?? [])],
      },
      seen,
    };
  }

  function variantsOf(schema: JsonSchema): JsonSchema[] {
    return schema.oneOf ?? schema.anyOf ?? [];
  }

  function typeLabel(input: JsonSchema, seen: ReadonlySet<string>): string {
    const { schema } = resolve(input, seen);
    const types = Array.isArray(schema.type) ? schema.type : [schema.type ?? ""];
    const variants = variantsOf(schema).filter((variant) => variant.type !== "null");
    const isNullable = types.includes("null") || variants.length < variantsOf(schema).length;
    const base = types.find((type) => type && type !== "null") ?? "";
    const nullSuffix = isNullable ? " or null" : "";
    if (variants.length > 0) {
      return `${[...new Set(variants.map((variant) => typeLabel(variant, seen)))].join(" or ")}${nullSuffix}`;
    }
    if (base === "array") {
      return `array of ${schema.items ? typeLabel(schema.items, seen) : "values"}${nullSuffix}`;
    }
    if (base === "object" && !schema.properties && typeof schema.additionalProperties === "object") {
      return `map of ${typeLabel(schema.additionalProperties, seen)}${nullSuffix}`;
    }
    const format = schema.format ? ` (${schema.format})` : "";
    return `${base || (schema.properties ? "object" : "value")}${format}${nullSuffix}`;
  }

  function notes(input: JsonSchema, seen: ReadonlySet<string>, description?: string): string {
    const { schema } = resolve(input, seen);
    const variantValues = variantsOf(schema).flatMap((variant) => resolve(variant, seen).schema.enum ?? []);
    const values = schema.enum ?? variantValues;
    const text = description ?? schema.description;
    const parts: [boolean, () => string][] = [
      [Boolean(text), () => escapeHtml(text ?? "")],
      [values.length > 0, () => `One of: ${values.map((value) => code(JSON.stringify(value))).join(", ")}.`],
      [
        schema.minLength !== undefined || schema.maxLength !== undefined,
        () => `Length: ${schema.minLength ?? 0} to ${schema.maxLength ?? "any"} characters.`,
      ],
      [
        schema.minimum !== undefined || schema.maximum !== undefined,
        () => `From ${schema.minimum ?? "any"} to ${schema.maximum ?? "any"}.`,
      ],
      [schema.exclusiveMinimum !== undefined, () => `Greater than ${schema.exclusiveMinimum}.`],
      [
        schema.minItems !== undefined || schema.maxItems !== undefined,
        () => `${schema.minItems ?? 0} to ${schema.maxItems ?? "any"} items.`,
      ],
      [Boolean(schema.pattern), () => `Pattern: ${code(schema.pattern ?? "")}.`],
      [schema.default !== undefined, () => `Default: ${code(JSON.stringify(schema.default))}.`],
    ];
    return parts
      .filter(([applies]) => applies)
      .map(([, render]) => render())
      .join(" ");
  }

  function fieldRows(input: JsonSchema, prefix: string, seen: ReadonlySet<string>, depth: number): FieldRow[] {
    const resolved = resolve(input, seen);
    const schema = resolved.schema;
    if (depth > MAX_DEPTH) {
      return [];
    }
    if (schema.items && !schema.properties) {
      return fieldRows(schema.items, `${prefix.replace(/\.$/, "")}[].`, resolved.seen, depth + 1);
    }
    const variants = variantsOf(schema).filter((variant) => resolve(variant, resolved.seen).schema.properties);
    if (variants.length > 0) {
      return variants.flatMap((variant, index) =>
        fieldRows(variant, prefix, resolved.seen, depth + 1).map((row) => ({
          ...row,
          notes: `Option ${index + 1} of ${variants.length}. ${row.notes}`.trim(),
        })),
      );
    }
    return Object.entries(schema.properties ?? {}).flatMap(([key, child]) => [
      {
        name: `${prefix}${key}`,
        type: typeLabel(child, resolved.seen),
        isRequired: schema.required?.includes(key) ?? false,
        notes: notes(child, resolved.seen),
      },
      ...fieldRows(child, `${prefix}${key}.`, resolved.seen, depth + 1),
    ]);
  }

  function fieldTable(rows: FieldRow[], nameLabel: string): string {
    const body = rows
      .map(
        (row) =>
          `<tr><td>${code(row.name)}${row.isRequired ? ' <span class="api-required">required</span>' : ""}<span class="api-type">${escapeHtml(row.type)}</span></td><td>${row.notes}</td></tr>`,
      )
      .join("");
    return `<table class="api-fields"><thead><tr><th>${nameLabel}</th><th>Description</th></tr></thead><tbody>${body}</tbody></table>`;
  }

  function bodySection(title: string, content: Record<string, { schema?: JsonSchema }>): string {
    const [mediaType = "", media] = Object.entries(content)[0] ?? [];
    if (!media?.schema) {
      return `<h3>${title}</h3><p>Content type ${code(mediaType)}.</p>`;
    }
    const rows = fieldRows(media.schema, "", new Set(), 0);
    const fields =
      rows.length > 0 ? fieldTable(rows, "Field") : `<p>Type: ${escapeHtml(typeLabel(media.schema, new Set()))}.</p>`;
    return `<h3>${title}</h3><p>Content type ${code(mediaType)}.</p>${fields}`;
  }

  function endpointHtml(id: string, method: string, path: string, operation: Operation): string {
    const heading = sentence(operationParts(operation.operationId).action);
    const parts = [
      `<h2 id="${id}">${escapeHtml(heading)}</h2>`,
      `<div class="api-route"><span class="api-method" data-method="${method}">${method.toUpperCase()}</span>${code(path)}</div>`,
    ];
    if (operation.description) {
      parts.push(`<p>${escapeHtml(operation.description)}</p>`);
    }
    parts.push(`<p class="api-access"><strong>Access:</strong> ${policyLabel(operation["x-auth-policy"])}.</p>`);
    if (operation["x-secrets"]?.length) {
      parts.push(
        `<p class="api-access"><strong>Secret fields:</strong> ${operation["x-secrets"].map(code).join(", ")}. They are shown once and never logged.</p>`,
      );
    }
    for (const [location, title] of [
      ["path", "Path parameters"],
      ["query", "Query parameters"],
      ["header", "Headers"],
    ] as const) {
      const parameters = (operation.parameters ?? []).filter((parameter) => parameter.in === location);
      if (parameters.length === 0) {
        continue;
      }
      const rows = parameters.map((parameter) => ({
        name: parameter.name,
        type: parameter.schema ? typeLabel(parameter.schema, new Set()) : "string",
        isRequired: parameter.required ?? false,
        notes: notes(parameter.schema ?? {}, new Set(), parameter.description),
      }));
      parts.push(`<h3>${title}</h3>${fieldTable(rows, "Name")}`);
    }
    if (operation.requestBody) {
      parts.push(bodySection("Request body", operation.requestBody.content));
    }
    const statuses = Object.entries(operation.responses).sort(([a], [b]) => a.localeCompare(b));
    const statusRows = statuses
      .map(([status, response]) => `<tr><td>${code(status)}</td><td>${escapeHtml(response.description)}</td></tr>`)
      .join("");
    parts.push(
      `<h3>Responses</h3><table class="api-fields"><thead><tr><th>Status</th><th>Description</th></tr></thead><tbody>${statusRows}</tbody></table>`,
    );
    if (statuses.some(([status]) => Number(status) >= 400)) {
      parts.push(
        '<p>Errors use the problem format described in <a href="/api/introduction#errors">Errors</a> and in the <a href="/errors/api-errors">API error codes</a>.</p>',
      );
    }
    for (const [status, response] of statuses) {
      const isSuccess = status.startsWith("2");
      const json = response.content?.["application/json"];
      if (isSuccess && json?.schema) {
        parts.push(bodySection(`Response ${status}`, { "application/json": json }));
      }
    }
    return parts.join("");
  }

  const byTag = new Map<string, { id: string; method: string; path: string; operation: Operation }[]>();
  const usedIds = new Map<string, number>();
  for (const [path, item] of Object.entries(openApi.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) {
        continue;
      }
      const base = `${method}-${path}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const count = (usedIds.get(base) ?? 0) + 1;
      usedIds.set(base, count);
      const { tag } = operationParts(operation.operationId);
      const endpoints = byTag.get(tag) ?? [];
      endpoints.push({ id: count === 1 ? base : `${base}-${count}`, method, path, operation });
      byTag.set(tag, endpoints);
    }
  }

  const tags = [...byTag.keys()].sort((a, b) => tagTitle(a).localeCompare(tagTitle(b)));
  const reference: ApiReference = { sections: [{ title: "Endpoints", pages: [] }], pages: [], entries: [] };
  for (const tag of tags) {
    const slug = `api/${tag}`;
    if (!TAG_SLUG.test(tag) || slug === API_INTRODUCTION) {
      throw new Error(`the OpenAPI tag ${tag} cannot be a page of the API reference`);
    }
    const title = tagTitle(tag);
    const endpoints = byTag.get(tag) ?? [];
    reference.sections[0]?.pages.push(slug);
    reference.pages.push({
      slug,
      title,
      description: `Endpoints of the ${title} group.`,
      html: endpoints
        .map((endpoint) => endpointHtml(endpoint.id, endpoint.method, endpoint.path, endpoint.operation))
        .join(""),
      toc: endpoints.map((endpoint) => ({
        id: endpoint.id,
        text: sentence(operationParts(endpoint.operation.operationId).action),
        depth: 2,
      })),
    });
    for (const endpoint of endpoints) {
      reference.entries.push({
        slug,
        title: `${title}: ${operationParts(endpoint.operation.operationId).action}`,
        description: `${endpoint.method.toUpperCase()} ${endpoint.path}`,
        headings: [],
        text: `${title} ${endpoint.operation.operationId} ${endpoint.operation.description ?? ""}`.trim(),
        anchor: endpoint.id,
        method: endpoint.method.toUpperCase(),
      });
    }
  }
  return reference;
}
