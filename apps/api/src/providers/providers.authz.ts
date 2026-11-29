import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "products:manage", scope: "products:read" } as const;
const writeMapping = { permission: "products:manage", scope: "products:write", writes: "mode" } as const;
const writeConnection = { permission: "providers:manage", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "providers.sync": writeMapping,
  "providerEvents.retry": writeMapping,
  "providers.list": read,
  "providers.get": read,
  "providers.catalog": read,
  "providerMappings.list": read,
  "providerEvents.list": read,
  "providers.create": writeConnection,
  "providers.update": writeConnection,
  "providers.delete": writeConnection,
  "providers.test": writeConnection,
  "providerMappings.create": writeMapping,
  "providerMappings.update": writeMapping,
  "providerMappings.delete": writeMapping,
};
