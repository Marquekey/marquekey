import type { NoticeEntry } from "@marquekey/platform/entries";
import { PERMISSIONS, type Permission, type Role, roleAllows } from "@marquekey/platform/roles";
import type { Principal } from "../infra/context.ts";

export interface Member {
  userId: string;
  role: Role;
  isInstanceOperator: boolean;
}

export function noticeRoleOf(principal: Pick<Principal, "role" | "resellerId">): Role {
  return principal.resellerId !== null && principal.role === "admin" ? "owner" : (principal.role ?? "none");
}

export function permissionOf(name: string): Permission {
  if (!Object.hasOwn(PERMISSIONS, name)) {
    throw new Error(`the notification catalog names an unknown permission: ${name}`);
  }
  return name as Permission;
}

export function eligibilityOf(entry: Pick<NoticeEntry, "audience">, member: Omit<Member, "userId">) {
  const { audience } = entry;
  switch (audience.kind) {
    case "permission": {
      const permission = permissionOf(audience.permission);
      return {
        isEligible: roleAllows(member.role, permission, "read", "live"),
        isDefault: roleAllows(member.role, permission, "write", "live"),
      };
    }
    case "roles": {
      const holds = audience.roles.includes(member.role);
      return { isEligible: holds, isDefault: holds };
    }
    case "operator":
      return { isEligible: member.isInstanceOperator, isDefault: member.isInstanceOperator };
  }
}
