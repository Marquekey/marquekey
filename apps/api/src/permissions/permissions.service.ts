import type { Mode } from "@marquekey/contracts/primitives";
import { GRANT_ROLES, type GrantRole } from "@marquekey/db/enterprise/roles";
import {
  ACCESS_LEVELS,
  type Access,
  type AccessLevel,
  levelAllows,
  PERMISSIONS,
  type Permission,
  ROLES,
  type Role,
  roleLevel,
} from "@marquekey/platform/roles";
import { API_KEY_SCOPES, SCOPE_PERMISSIONS } from "../api-keys/api-keys.catalog.ts";
import type { AuthzMatrix, AuthzRow } from "../infra/authz.registry.ts";
import type { GrantLevels, Principal } from "../infra/context.ts";
import type { OpenApiDocument } from "../infra/openapi.ts";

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
] as const satisfies readonly Permission[];

export type ProductPermission = (typeof PRODUCT_PERMISSIONS)[number];

const PRODUCT_PERMISSION_SET: ReadonlySet<string> = new Set(PRODUCT_PERMISSIONS);

export function isProductPermission(permission: string): permission is ProductPermission {
  return PRODUCT_PERMISSION_SET.has(permission);
}

const RANK: Record<AccessLevel, number> = { none: 0, read: 1, test: 2, full: 3 };

export function isLevelWithin(level: AccessLevel, of: AccessLevel): boolean {
  return RANK[level] <= RANK[of];
}

function widerLevel(a: AccessLevel, b: AccessLevel): AccessLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

export function presetLevels(role: Role): GrantLevels {
  return Object.fromEntries(PRODUCT_PERMISSIONS.map((permission) => [permission, roleLevel(role, permission)]));
}

export const GRANT_PRESETS: Readonly<Record<GrantRole, GrantLevels>> = Object.fromEntries(
  GRANT_ROLES.map((role) => [role, presetLevels(role)]),
) as Record<GrantRole, GrantLevels>;

const SEPARATOR = "=";

export function storedPermissions(levels: Readonly<Partial<Record<ProductPermission, AccessLevel>>>): string[] {
  return PRODUCT_PERMISSIONS.flatMap((permission) => {
    const level = levels[permission] ?? "none";
    return level === "none" ? [] : [`${permission}${SEPARATOR}${level}`];
  });
}

function isAccessLevel(value: string): value is AccessLevel {
  return (ACCESS_LEVELS as readonly string[]).includes(value);
}

export function customLevels(stored: readonly string[], isArchived: boolean): GrantLevels {
  const levels: Record<string, AccessLevel> = Object.fromEntries(
    PRODUCT_PERMISSIONS.map((permission) => [permission, "none"]),
  );
  if (isArchived) {
    return levels;
  }
  for (const entry of stored) {
    const at = entry.lastIndexOf(SEPARATOR);
    const permission = entry.slice(0, at);
    const level = entry.slice(at + 1);
    if (isProductPermission(permission) && isAccessLevel(level)) {
      levels[permission] = level;
    }
  }
  return levels;
}

export function levelOf(levels: GrantLevels, permission: string): AccessLevel {
  return levels[permission] ?? "none";
}

export function mergeLevels(a: GrantLevels, b: GrantLevels): GrantLevels {
  return Object.fromEntries(
    PRODUCT_PERMISSIONS.map((permission) => [permission, widerLevel(levelOf(a, permission), levelOf(b, permission))]),
  );
}

export type ProductReach = { only: ReadonlySet<string> } | { except: ReadonlySet<string> } | null;

function reachOf(
  byProduct: ReadonlyMap<string, GrantLevels>,
  vendorAllows: boolean,
  permission: ProductPermission,
  access: Access,
  mode: Mode,
): ProductReach {
  const allowed = new Set<string>();
  const denied = new Set<string>();
  for (const [productId, levels] of byProduct) {
    (levelAllows(levelOf(levels, permission), access, mode) ? allowed : denied).add(productId);
  }
  if (!vendorAllows) {
    return { only: allowed };
  }
  return denied.size > 0 ? { except: denied } : null;
}

function intersectReach(a: ProductReach, b: ProductReach): ProductReach {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  if ("only" in a && "only" in b) {
    return { only: new Set([...a.only].filter((id) => b.only.has(id))) };
  }
  if ("except" in a && "except" in b) {
    return { except: new Set([...a.except, ...b.except]) };
  }
  const only = "only" in a ? a.only : (b as { only: ReadonlySet<string> }).only;
  const except = "except" in a ? a.except : (b as { except: ReadonlySet<string> }).except;
  return { only: new Set([...only].filter((id) => !except.has(id))) };
}

type ReachPrincipal = Pick<Principal, "role" | "grants" | "apiKey">;

export function vendorRoleAllows(
  principal: Pick<Principal, "role">,
  permission: Permission,
  access: Access,
  mode: Mode,
) {
  return principal.role !== null && levelAllows(roleLevel(principal.role, permission), access, mode);
}

function isEmpty(reach: ProductReach): boolean {
  return reach !== null && "only" in reach && reach.only.size === 0;
}

export function credentialReach(principal: ReachPrincipal): ProductReach {
  const keyProducts = principal.apiKey?.productIds;
  const keyGrants = principal.grants?.key;
  return intersectReach(
    keyProducts ? { only: new Set(keyProducts) } : null,
    keyGrants ? { only: new Set(keyGrants.keys()) } : null,
  );
}

export interface ProductAccess {
  allowed: boolean;
  reach: ProductReach;
}

export function productAccess(
  principal: ReachPrincipal,
  permission: Permission,
  access: Access,
  mode: Mode,
): ProductAccess {
  const vendorAllows = vendorRoleAllows(principal, permission, access, mode);
  const base = credentialReach(principal);
  if (!principal.grants || !isProductPermission(permission)) {
    return { allowed: vendorAllows && !isEmpty(base), reach: base };
  }
  const user = reachOf(principal.grants.user, vendorAllows, permission, access, mode);
  const key = principal.grants.key ? reachOf(principal.grants.key, false, permission, access, mode) : null;
  const reach = intersectReach(intersectReach(base, user), key);
  return { allowed: !isEmpty(reach), reach };
}

export function reachIncludes(reach: ProductReach, productId: string): boolean {
  if (reach === null) {
    return true;
  }
  return "only" in reach ? reach.only.has(productId) : !reach.except.has(productId);
}

export function effectiveLevel(
  principal: Pick<Principal, "role" | "grants">,
  permission: Permission,
  productId: string | null,
): AccessLevel {
  const vendor = principal.role === null ? "none" : roleLevel(principal.role, permission);
  if (productId === null || !principal.grants || !isProductPermission(permission)) {
    return vendor;
  }
  const granted = principal.grants.user.get(productId);
  return granted ? levelOf(granted, permission) : vendor;
}

export function listRoles() {
  return {
    roles: [...ROLES],
    permissions: Object.entries(PERMISSIONS).map(([name, entry]) => ({
      name,
      levels: entry.roles,
      isProductLevel: isProductPermission(name),
    })),
    scopes: API_KEY_SCOPES.map((scope) => ({ name: scope, ...SCOPE_PERMISSIONS[scope] })),
    grantRoles: [...GRANT_ROLES],
    grantPresets: GRANT_ROLES.map((role) => ({ role, levels: GRANT_PRESETS[role] })),
  };
}

const READ_METHODS = new Set(["get", "head", "options"]);

function resellerReachOf(reseller: AuthzRow["reseller"]): "no" | "yes" | "licensed" {
  if (reseller === "licensed") {
    return "licensed";
  }
  return reseller ? "yes" : "no";
}

export function listOperations(document: OpenApiDocument, matrix: AuthzMatrix) {
  return Object.values(document.paths ?? {}).flatMap((item) =>
    Object.entries(item).flatMap(([method, operation]) => {
      const operationId = operation.operationId;
      const row = operationId !== undefined && Object.hasOwn(matrix, operationId) ? matrix[operationId] : undefined;
      if (operationId === undefined || !row) {
        return [];
      }
      return [
        {
          operationId,
          access: row.access ?? (READ_METHODS.has(method) ? ("read" as const) : ("write" as const)),
          writes: row.writes ?? null,
          permission: row.permission ?? null,
          resellerPermission: row.resellerPermission ?? null,
          reseller: resellerReachOf(row.reseller),
        },
      ];
    }),
  );
}
