import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { AccessLevel } from "@marquekey/platform/roles";
import { pagedQuery } from "../../infra/paged.ts";

export const PRODUCT_PERMISSIONS = [
  "products:manage",
  "product_hosts:manage",
  "catalog:manage",
  "metadata_schemas:manage",
  "plans:manage",
  "customers:manage",
  "licenses:manage",
  "licenses:operate",
  "store:manage",
  "payment_links:manage",
  "sales_contacts:manage",
  "webhooks:manage",
  "artifacts:manage",
  "simulator:run",
  "events:read",
  "resellers:manage",
  "resellers:assign",
  "emission_reports:manage",
  "distribution:manage",
] as const;

export type ProductPermission = (typeof PRODUCT_PERMISSIONS)[number];

export type Levels = Record<ProductPermission, AccessLevel>;

export const GRANT_ROLES = ["admin", "developer", "sales", "support", "viewer"] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];

export const SUBJECT_KINDS = ["user", "scim_group", "api_key"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export const LEVELS: readonly AccessLevel[] = ["none", "read", "test", "full"];

export const LEVEL_LABELS: Record<AccessLevel, MessageDescriptor> = {
  none: msg`None`,
  read: msg`Read`,
  test: msg`Test`,
  full: msg`Full`,
};

export const PERMISSION_LABELS: Record<ProductPermission, MessageDescriptor> = {
  "products:manage": msg`Products`,
  "product_hosts:manage": msg`Product hosts`,
  "catalog:manage": msg`Features and limits`,
  "metadata_schemas:manage": msg`Metadata schemas`,
  "plans:manage": msg`Plans`,
  "customers:manage": msg`Customers and contacts`,
  "licenses:manage": msg`Licenses`,
  "licenses:operate": msg`Keys and activations`,
  "store:manage": msg`Store, prices and orders`,
  "payment_links:manage": msg`Payment links`,
  "sales_contacts:manage": msg`Sales contacts`,
  "webhooks:manage": msg`Webhooks`,
  "artifacts:manage": msg`Artifacts`,
  "simulator:run": msg`Simulator`,
  "events:read": msg`Events, usage and reports`,
  "resellers:manage": msg`Resellers`,
  "resellers:assign": msg`Reseller plans`,
  "emission_reports:manage": msg`Emission reports`,
  "distribution:manage": msg`Distribution brands`,
};

export const SUBJECT_LABELS: Record<SubjectKind, MessageDescriptor> = {
  user: msg`Person`,
  scim_group: msg`Directory group`,
  api_key: msg`API key`,
};

export interface CustomRole {
  id: string;
  name: string;
  description: string | null;
  permissions: Levels;
  grantCount: number;
  createdAt: string;
  archivedAt: string | null;
}

export interface ProductGrant {
  id: string;
  productId: string;
  subjectKind: SubjectKind;
  subjectId: string;
  role: GrantRole | null;
  customRoleId: string | null;
  customRoleName: string | null;
  createdBy: string;
  createdAt: string;
}

export const ROLES_KEY = ["roles"] as const;
export const GRANTS_KEY = ["product-grants"] as const;

export const customRolesQuery = (archived: boolean) =>
  pagedQuery<CustomRole>([...ROLES_KEY, archived], archived ? "/v1/roles?archived=include" : "/v1/roles");

export const grantsQuery = pagedQuery<ProductGrant>(GRANTS_KEY, "/v1/product-grants");

export function noLevels(): Levels {
  return Object.fromEntries(PRODUCT_PERMISSIONS.map((permission) => [permission, "none"])) as Levels;
}

export function grantedCount(levels: Levels): number {
  return PRODUCT_PERMISSIONS.filter((permission) => levels[permission] !== "none").length;
}
