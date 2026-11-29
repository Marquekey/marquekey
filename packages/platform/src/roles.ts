import type { Mode } from "@marquekey/contracts/primitives";
import type { AccessLevel, Role } from "./entries.ts";
import { PERMISSIONS } from "./permissions.ts";

export { type AccessLevel, ROLES, type Role } from "./entries.ts";
export { PERMISSIONS };

export type Permission = keyof typeof PERMISSIONS;
export type Access = "read" | "write";

export const ACCESS_LEVELS = ["none", "read", "test", "full"] as const satisfies readonly AccessLevel[];

export function levelAllows(level: AccessLevel, access: Access, mode: Mode): boolean {
  switch (level) {
    case "full":
      return true;
    case "read":
      return access === "read";
    case "test":
      return access === "read" || mode !== "live";
    case "none":
      return false;
  }
}

export function roleLevel(role: Role, permission: Permission): AccessLevel {
  return role === "none" ? "none" : PERMISSIONS[permission].roles[role];
}

export function roleAllows(role: Role, permission: Permission, access: Access, mode: Mode): boolean {
  return levelAllows(roleLevel(role, permission), access, mode);
}
