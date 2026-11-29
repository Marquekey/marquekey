import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "catalog:manage", scope: "products:read" } as const;
const write = {
  permission: "catalog:manage",
  scope: "products:write",
  writes: "live",
  liveDenied: "catalog_requires_live",
} as const;
const readMetadata = { ...read, permission: "metadata_schemas:manage" } as const;
const writeMetadata = { ...write, permission: "metadata_schemas:manage" } as const;

export const authz: AuthzMatrix = {
  "features.list": read,
  "features.create": write,
  "features.update": write,
  "features.archive": write,
  "features.unarchive": write,
  "limits.list": read,
  "limits.create": write,
  "limits.update": write,
  "limits.archive": write,
  "limits.unarchive": write,
  "metadataSchemas.list": readMetadata,
  "metadataSchemas.create": writeMetadata,
  "catalog.export": readMetadata,
  "catalog.import": write,
};
