import type { Access, Permission } from "@marquekey/platform/roles";
import type { SCOPES } from "@marquekey/platform/scopes";

export type Scope = keyof typeof SCOPES;

export const SCOPE_PERMISSIONS: Record<Scope, { permission: Permission; access: Access }> = {
  "products:read": { permission: "products:manage", access: "read" },
  "products:write": { permission: "products:manage", access: "write" },
  "plans:read": { permission: "plans:manage", access: "read" },
  "plans:write": { permission: "plans:manage", access: "write" },
  "customers:read": { permission: "customers:manage", access: "read" },
  "customers:write": { permission: "customers:manage", access: "write" },
  "licenses:read": { permission: "licenses:manage", access: "read" },
  "licenses:write": { permission: "licenses:manage", access: "write" },
  "licenses:operate": { permission: "licenses:operate", access: "write" },
  "activations:read": { permission: "licenses:operate", access: "read" },
  "activations:write": { permission: "licenses:operate", access: "write" },
  "usage:read": { permission: "events:read", access: "read" },
  "events:read": { permission: "events:read", access: "read" },
  "webhooks:read": { permission: "webhooks:manage", access: "read" },
  "webhooks:write": { permission: "webhooks:manage", access: "write" },
  "siem:read": { permission: "siem:manage", access: "read" },
  "siem:write": { permission: "siem:manage", access: "write" },
  "audit:export": { permission: "audit:manage", access: "write" },
  "store:read": { permission: "store:manage", access: "read" },
  "store:write": { permission: "store:manage", access: "write" },
  "trials:write": { permission: "licenses:manage", access: "write" },
  "reports:read": { permission: "events:read", access: "read" },
  "reports:advanced": { permission: "reports:manage", access: "write" },
  "floating:operate": { permission: "licenses:operate", access: "write" },
  "payment_links:write": { permission: "payment_links:manage", access: "write" },
  "exports:read": { permission: "exports:read", access: "read" },
  "artifacts:read": { permission: "artifacts:manage", access: "read" },
  "artifacts:write": { permission: "artifacts:manage", access: "write" },
  "resellers:read": { permission: "resellers:manage", access: "read" },
  "resellers:write": { permission: "resellers:manage", access: "write" },
  "distribution:read": { permission: "distribution:manage", access: "read" },
  "distribution:write": { permission: "distribution:manage", access: "write" },
};

export const API_KEY_SCOPES = Object.keys(SCOPE_PERMISSIONS) as [Scope, ...Scope[]];
