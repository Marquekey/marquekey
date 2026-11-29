import type { CatalogSchema } from "./types.ts";

type Node = {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: Node;
  required?: string[];
  properties?: Record<string, Node>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    default:
      return false;
  }
}

function scalarFits(node: Node, value: unknown): boolean {
  if (
    typeof value === "number" &&
    ((node.minimum !== undefined && value < node.minimum) || (node.maximum !== undefined && value > node.maximum))
  ) {
    return false;
  }
  return !(typeof value === "string" && node.maxLength !== undefined && value.length > node.maxLength);
}

function fits(node: Node, value: unknown): boolean {
  if (node.type !== undefined && !typeMatches(node.type, value)) {
    return false;
  }
  if (node.enum !== undefined && !node.enum.includes(value)) {
    return false;
  }
  if (!scalarFits(node, value)) {
    return false;
  }
  if (Array.isArray(value) && node.items !== undefined) {
    const items = node.items;
    return value.every((item) => fits(items, item));
  }
  if (isRecord(value)) {
    const present = node.required?.every((key) => key in value) ?? true;
    return (
      present &&
      Object.entries(node.properties ?? {}).every(([key, child]) => !(key in value) || fits(child, value[key]))
    );
  }
  return true;
}

export function metadataMatches(claims: { msv?: number; meta?: unknown }, catalog: CatalogSchema | undefined): boolean {
  if (catalog?.metadataSchema === undefined || claims.msv === undefined) {
    return true;
  }
  return claims.msv === catalog.msv && fits(catalog.metadataSchema as Node, claims.meta);
}
