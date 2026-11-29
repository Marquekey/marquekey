import type { Db, Tx } from "@marquekey/db";
import { metaSchema } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { AppError } from "../infra/errors.ts";
import { type MetadataSchemaNode, storedMetadataSchema } from "./catalog.metadata-schema.ts";
import { latestSchema } from "./catalog.schemas.ts";

type Json = unknown;

function isRecord(value: Json): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeMatches(type: NonNullable<MetadataSchemaNode["type"]>, value: Json): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isSafeInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "null":
      return value === null;
  }
}

function scalarViolation(node: MetadataSchemaNode, value: Json, path: string): string | null {
  if (node.type !== undefined && !typeMatches(node.type, value)) {
    return `${path}: expected ${node.type}`;
  }
  if (node.enum !== undefined && !node.enum.some((allowed) => allowed === value)) {
    return `${path}: not one of the allowed values`;
  }
  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) {
      return `${path}: below ${node.minimum}`;
    }
    if (node.maximum !== undefined && value > node.maximum) {
      return `${path}: above ${node.maximum}`;
    }
  }
  if (typeof value === "string" && node.maxLength !== undefined && [...value].length > node.maxLength) {
    return `${path}: longer than ${node.maxLength}`;
  }
  return null;
}

function objectViolation(
  node: MetadataSchemaNode,
  value: Record<string, Json>,
  options: { partial: boolean },
  path: string,
): string | null {
  const missing = options.partial ? undefined : (node.required ?? []).find((key) => !Object.hasOwn(value, key));
  if (missing !== undefined) {
    return `${path}.${missing}: required`;
  }
  for (const [key, item] of Object.entries(value)) {
    const child = node.properties && Object.hasOwn(node.properties, key) ? node.properties[key] : undefined;
    if (child === undefined) {
      if (node.additionalProperties === false) {
        return `${path}.${key}: not allowed`;
      }
      continue;
    }
    const found = firstViolation(child, item, options, `${path}.${key}`);
    if (found) {
      return found;
    }
  }
  return null;
}

function firstViolation(
  node: MetadataSchemaNode,
  value: Json,
  options: { partial: boolean },
  path = "meta",
): string | null {
  const own = scalarViolation(node, value, path);
  if (own) {
    return own;
  }
  if (Array.isArray(value) && node.items !== undefined) {
    for (const [index, item] of value.entries()) {
      const found = firstViolation(node.items, item, options, `${path}[${index}]`);
      if (found) {
        return found;
      }
    }
  }
  return isRecord(value) ? objectViolation(node, value, options, path) : null;
}

function invalid(reason: string) {
  return new AppError(
    "invalid_metadata",
    defineMessage("metadata: {reason}"),
    { reason },
    { setting: "metadata", reason },
  );
}

export async function checkMetadata(
  db: Db | Tx,
  scope: { vendorId: string; productId: string },
  metadata: Record<string, Json> | null | undefined,
  options: { partial: boolean },
): Promise<{ msv: number | null }> {
  if (!metadata || Object.keys(metadata).length === 0) {
    return { msv: null };
  }
  const shape = metaSchema.safeParse(metadata);
  if (!shape.success) {
    throw invalid("too large or too deeply nested");
  }
  const schema = await latestSchema(db, scope.vendorId, scope.productId);
  if (!schema) {
    return { msv: null };
  }
  const violation = firstViolation(storedMetadataSchema(schema.schema), metadata, options);
  if (violation) {
    throw invalid(violation);
  }
  return { msv: schema.version };
}
