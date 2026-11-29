import { z } from "zod";

const METADATA_TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"] as const;

export interface MetadataSchemaNode {
  type?: (typeof METADATA_TYPES)[number];
  enum?: (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  description?: string;
  items?: MetadataSchemaNode;
  required?: string[];
  properties?: Record<string, MetadataSchemaNode>;
  additionalProperties?: boolean;
}

export interface MetadataSchemaLimits {
  depth: number;
  enumValues: number;
  properties: number;
  text: number;
}

function nodeSchema(limits: MetadataSchemaLimits, depth: number): z.ZodType<MetadataSchemaNode> {
  if (depth > limits.depth) {
    return z.never() as unknown as z.ZodType<MetadataSchemaNode>;
  }
  return z.strictObject({
    type: z.enum(METADATA_TYPES).optional(),
    enum: z
      .array(z.union([z.string().max(limits.text), z.number(), z.boolean(), z.null()]))
      .min(1)
      .max(limits.enumValues)
      .optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    maxLength: z.number().int().min(0).max(1_000_000).optional(),
    description: z.string().max(limits.text).optional(),
    items: z.lazy(() => nodeSchema(limits, depth + 1)).optional(),
    required: z.array(z.string().min(1).max(64)).max(limits.properties).optional(),
    properties: z
      .record(
        z.string().min(1).max(64),
        z.lazy(() => nodeSchema(limits, depth + 1)),
      )
      .refine((value) => Object.keys(value).length <= limits.properties)
      .optional(),
    additionalProperties: z.boolean().optional(),
  }) as unknown as z.ZodType<MetadataSchemaNode>;
}

const storedNodeSchema: z.ZodType<MetadataSchemaNode> = z.lazy(() =>
  z.strictObject({
    type: z.enum(METADATA_TYPES).optional(),
    enum: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    maxLength: z.number().int().min(0).optional(),
    description: z.string().optional(),
    items: storedNodeSchema.optional(),
    required: z.array(z.string()).optional(),
    properties: z.record(z.string(), storedNodeSchema).optional(),
    additionalProperties: z.boolean().optional(),
  }),
) as unknown as z.ZodType<MetadataSchemaNode>;

export function storedMetadataSchema(value: unknown): MetadataSchemaNode {
  return storedNodeSchema.parse(value);
}

export function parseMetadataSchema(value: unknown, limits: MetadataSchemaLimits): MetadataSchemaNode | null {
  const parsed = nodeSchema(limits, 0).safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface Suggestion {
  field: string;
  as: "feature" | "limit";
}

export function suggestionsOf(schema: { properties?: Record<string, { type?: string }> }): Suggestion[] {
  const suggestions: Suggestion[] = [];
  for (const [field, node] of Object.entries(schema.properties ?? {})) {
    if (node.type === "boolean") {
      suggestions.push({ field, as: "feature" });
    } else if (node.type === "integer") {
      suggestions.push({ field, as: "limit" });
    }
  }
  return suggestions;
}
