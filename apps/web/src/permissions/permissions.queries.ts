import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Role } from "../infra/session.ts";

export type PermissionLevel = "full" | "test" | "read" | "none";

export interface PermissionsCatalog {
  roles: Role[];
  permissions: { name: string; levels: Record<Exclude<Role, "none">, PermissionLevel> }[];
  scopes: { name: string; permission: string; access: "read" | "write" }[];
  grantRoles: Exclude<Role, "owner" | "none">[];
  grantPresets: { role: Exclude<Role, "owner" | "none">; levels: Record<string, PermissionLevel> }[];
  operations: OperationRule[];
}

export interface OperationRule {
  operationId: string;
  access: "read" | "write";
  writes: "live" | "mode" | null;
  permission: string | null;
  resellerPermission: string | null;
  reseller: "no" | "yes" | "licensed";
}

const PERMISSIONS_KEY = ["permissions"] as const;

export const permissionsQuery = queryOptions({
  queryKey: PERMISSIONS_KEY,
  queryFn: () => api<PermissionsCatalog>("GET", "/v1/permissions"),
  staleTime: Number.POSITIVE_INFINITY,
});
