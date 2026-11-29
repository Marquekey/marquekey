import { type ResellerMemberRole, resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { resellers } from "@marquekey/db/resellers";
import { users } from "@marquekey/db/users";
import type { NoticeEntry } from "@marquekey/platform/entries";
import type { Role } from "@marquekey/platform/roles";
import { and, eq, isNull } from "drizzle-orm";
import type { BaseDeps, Tx } from "../infra/context.ts";
import { RESELLER_ROLE_EQUIVALENTS } from "../infra/reseller-roles.ts";
import { eligibilityOf, type Member } from "../notifications/notifications.audience.ts";

export function resellerNoticeRole(role: ResellerMemberRole): Role {
  return role === "reseller_admin" ? "owner" : RESELLER_ROLE_EQUIVALENTS[role];
}

export interface Audience {
  eligible: string[];
  byDefault: string[];
}

export async function activeMembers(db: BaseDeps["db"] | Tx, vendorId: string): Promise<Member[]> {
  return db
    .select({ userId: memberships.userId, role: memberships.role, isInstanceOperator: users.isInstanceOperator })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.vendorId, vendorId), isNull(users.deactivatedAt)));
}

export async function activeResellerMembers(
  db: BaseDeps["db"] | Tx,
  vendorId: string,
  resellerId: string,
): Promise<Member[]> {
  const rows = await db
    .select({
      userId: resellerMembers.userId,
      role: resellerMembers.role,
      isInstanceOperator: users.isInstanceOperator,
    })
    .from(resellerMembers)
    .innerJoin(users, eq(users.id, resellerMembers.userId))
    .where(
      and(
        eq(resellerMembers.vendorId, vendorId),
        eq(resellerMembers.resellerId, resellerId),
        isNull(users.deactivatedAt),
      ),
    );
  return rows.map((row) => ({ ...row, role: resellerNoticeRole(row.role) }));
}

export async function vendorSeesReseller(db: BaseDeps["db"] | Tx, vendorId: string, resellerId: string) {
  const [row] = await db
    .select({ vendorAccess: resellers.vendorAccess })
    .from(resellers)
    .where(and(eq(resellers.vendorId, vendorId), eq(resellers.id, resellerId)));
  return row?.vendorAccess === "full";
}

export function resolveAudience(entry: Pick<NoticeEntry, "audience">, members: readonly Member[]): Audience {
  const eligible: string[] = [];
  const byDefault: string[] = [];
  for (const member of members) {
    const { isEligible, isDefault } = eligibilityOf(entry, member);
    if (isEligible) {
      eligible.push(member.userId);
    }
    if (isDefault) {
      byDefault.push(member.userId);
    }
  }
  return { eligible, byDefault };
}
