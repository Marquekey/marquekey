import type { Mode } from "@marquekey/contracts/primitives";
import type { ResellerMemberRole } from "@marquekey/db/enterprise/resellers";
import { resellers } from "@marquekey/db/resellers";
import { defineMessage } from "@marquekey/i18n";
import type { Role } from "@marquekey/platform/roles";
import { and, eq, inArray } from "drizzle-orm";
import { sessionWithinPolicy } from "../../auth-policies/auth-policies.service.ts";
import type { BaseDeps, Session } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError } from "../../infra/errors.ts";
import { RESELLER_ROLE_EQUIVALENTS } from "../../infra/reseller-roles.ts";
import type { SessionMembership } from "../../infra/session-membership.ts";

export interface ResellerAccess {
  vendorId: string;
  resellerId: string;
  role: Role;
  ssoRequired: boolean;
}

export async function resellerAccessOf(
  deps: BaseDeps,
  session: Session,
  mode: Mode,
  memberships: readonly SessionMembership[],
): Promise<ResellerAccess | null> {
  const rows = memberships.filter((row) => row.kind === "reseller");
  const vendorIds = [...new Set(rows.map((row) => row.vendorId))];
  const vendorId = session.vendorId ?? (vendorIds.length === 1 ? vendorIds[0] : undefined);
  const own = rows.filter((row) => row.vendorId === vendorId);
  if (vendorId === undefined || own.length === 0) {
    return null;
  }
  const scoped = await withVendor(deps, vendorId);
  const [reseller] = await scoped.db
    .select({ id: resellers.id })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, vendorId),
        eq(resellers.mode, mode),
        inArray(
          resellers.id,
          own.flatMap((row) => (row.resellerId === null ? [] : [row.resellerId])),
        ),
      ),
    );
  const member = own.find((row) => row.resellerId === reseller?.id);
  if (!reseller || !member) {
    throw new AppError("forbidden", defineMessage("you are not a member of a reseller in {mode} mode"), { mode });
  }
  if (!sessionWithinPolicy(member, session, deps.now())) {
    throw new AppError("unauthenticated", defineMessage("this vendor needs a newer sign-in; sign in again"));
  }
  return {
    vendorId,
    resellerId: reseller.id,
    role: RESELLER_ROLE_EQUIVALENTS[member.role as ResellerMemberRole],
    ssoRequired: member.ssoRequired,
  };
}
