import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { ResellerMemberRole } from "@marquekey/db/enterprise/resellers";
import { invitations } from "@marquekey/db/invitations";
import { memberships } from "@marquekey/db/members";
import { resellers } from "@marquekey/db/resellers";
import { users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addHours } from "@marquekey/platform/time";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { assertWithinPlan } from "../cloud-plans/cloud-plans.limits.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Actor, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueEmail } from "../infra/mailer.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";

import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { RESELLER_ROLE_EQUIVALENTS } from "../infra/reseller-roles.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { dashboardLink, normalizeEmail } from "../users/users.service.ts";

const INVITATIONS_ORDER: Keyset = { sort: invitations.createdAt, id: invitations.id, direction: "desc" };

const INVITATION_PREFIX = "mk_inv_";
const INVALID_INVITATION = defineMessage("this invitation is not valid, was already used or has expired");

type InvitationRow = typeof invitations.$inferSelect;

function invitationView(row: InvitationRow, now: Date) {
  let status: "pending" | "accepted" | "revoked" | "expired" = "pending";
  if (row.acceptedAt) {
    status = "accepted";
  } else if (row.revokedAt) {
    status = "revoked";
  } else if (row.expiresAt <= now) {
    status = "expired";
  }
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export const GRANTABLE_ROLES = ["owner", "admin", "developer", "sales", "support", "viewer", "none"] as const;

export async function assertCanGrantRole(deps: Deps, principal: Principal, role: Role) {
  if (role === "owner" && principal.role !== "owner") {
    throw new AppError("forbidden", defineMessage("only an owner can make someone an owner"));
  }
  if (role === "none") {
    await assertCapabilityEnabled(deps, "auth.productRoles", principal.vendorId);
  }
}

export async function listInvitations(deps: Pick<Deps, "db" | "now">, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "inv_");
  const rows = await deps.db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.vendorId, principal.vendorId),
        isNull(invitations.resellerId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        afterPosition(window, INVITATIONS_ORDER),
      ),
    )
    .orderBy(...orderOf(INVITATIONS_ORDER))
    .limit(window.limit + 1);
  const now = deps.now();
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => invitationView(row, now),
  );
}

export async function createInvitation(
  deps: Deps,
  principal: Principal,
  input: { email: string; role: Role },
  ip: string,
) {
  if (principal.breakGlass) {
    throw new AppError("forbidden", defineMessage("break-glass access does not invite people"));
  }
  await assertCanGrantRole(deps, principal, input.role);
  if (input.role === "owner") {
    await assertOwnerProof(deps, principal);
  }
  const email = normalizeEmail(input.email);
  const now = deps.now();
  const limits = await readSettings(deps.db, ["invitations.perIpPerMinute", "invitations.perEmailPerDay"]);
  await enforceRateLimit(
    deps.db,
    `invitations:ip:${rateLimitAddress(ip)}`,
    { max: limits["invitations.perIpPerMinute"], seconds: 60 },
    now,
  );
  await enforceRateLimit(
    deps.db,
    `invitations:email:${email}`,
    { max: limits["invitations.perEmailPerDay"], seconds: 86_400 },
    now,
  );
  const ttlHours = await instanceSetting(deps.db, "invitations.ttlHours");
  const token = generateSecret(INVITATION_PREFIX);
  return deps.db.transaction(async (tx) => {
    const [vendor] = await tx
      .select({ name: vendors.name })
      .from(vendors)
      .where(eq(vendors.id, principal.vendorId))
      .for("update");
    const [member] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.vendorId, principal.vendorId), eq(users.email, email)));
    if (member) {
      throw new AppError("user_exists", defineMessage("{email} is already a member"), { email }, { setting: "email" });
    }
    await assertWithinPlan(tx, { vendorId: principal.vendorId, limit: "users", exceptUserId: "" }, now);
    await tx
      .update(invitations)
      .set({ revokedAt: now })
      .where(
        and(
          eq(invitations.vendorId, principal.vendorId),
          isNull(invitations.resellerId),
          sql`lower(${invitations.email}) = ${email}`,
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    const row = {
      id: newId("inv_", now),
      vendorId: principal.vendorId,
      email,
      role: input.role,
      tokenHash: hashSecret(token),
      invitedBy: principal.userId,
      expiresAt: addHours(now, ttlHours),
      createdAt: now,
    };
    await tx.insert(invitations).values(row);
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "user.invited",
        vendorId: principal.vendorId,
        at: now,
        data: { invitationId: row.id, role: input.role },
      },
    );
    await enqueueEmail(tx, deps, {
      to: email,
      locale: null,
      vendor: { id: principal.vendorId, mode: principal.mode },
      subject: defineMessage("You are invited to {vendor} on Marquekey"),
      values: { vendor: vendor?.name ?? "", hours: ttlHours },
      lines: [
        defineMessage("You were invited to join {vendor}."),
        defineMessage("The invitation expires in {hours} hours."),
      ],
      action: {
        label: defineMessage("Accept invitation"),
        url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/invitations/accept", { token }),
        isSecret: true,
      },
    });
    return invitationView(
      { ...row, resellerId: null, mode: null, resellerRole: null, acceptedAt: null, revokedAt: null },
      now,
    );
  });
}

export interface ResellerInvitationInput {
  vendorId: string;
  productId: string;
  mode: string;
  mailMode: LiveOrTest;
  resellerId: string;
  resellerName: string;
  email: string;
  role: ResellerMemberRole;
  invitedBy: string | null;
  actor: Actor;
}

export async function inviteToReseller(
  tx: Tx,
  deps: Pick<Deps, "config" | "now" | "secrets">,
  input: ResellerInvitationInput,
) {
  const email = normalizeEmail(input.email);
  const now = deps.now();
  const ttlHours = await instanceSetting(tx, "invitations.ttlHours");
  const token = generateSecret(INVITATION_PREFIX);
  const pendingOfReseller = and(
    eq(invitations.vendorId, input.vendorId),
    eq(invitations.resellerId, input.resellerId),
    sql`lower(${invitations.email}) = ${email}`,
    isNull(invitations.acceptedAt),
    isNull(invitations.revokedAt),
  );
  await tx.update(invitations).set({ revokedAt: now }).where(pendingOfReseller);
  const row = {
    id: newId("inv_", now),
    vendorId: input.vendorId,
    email,
    role: RESELLER_ROLE_EQUIVALENTS[input.role],
    resellerId: input.resellerId,
    mode: input.mode,
    resellerRole: input.role,
    tokenHash: hashSecret(token),
    invitedBy: input.invitedBy,
    expiresAt: addHours(now, ttlHours),
    createdAt: now,
  };
  await tx.insert(invitations).values(row);
  await recordEvent(tx, input.actor, {
    action: "user.invited",
    vendorId: input.vendorId,
    productId: input.productId,
    mode: input.mode,
    resellerId: input.resellerId,
    at: now,
    data: { invitationId: row.id, role: row.role },
  });
  await enqueueEmail(tx, deps, {
    to: email,
    locale: null,
    vendor: { id: input.vendorId, mode: input.mailMode },
    subject: defineMessage("You are invited to {vendor} on Marquekey"),
    values: { vendor: input.resellerName, hours: ttlHours },
    lines: [
      defineMessage("You were invited to join {vendor}."),
      defineMessage("The invitation expires in {hours} hours."),
    ],
    action: {
      label: defineMessage("Accept invitation"),
      url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/invitations/accept", { token }),
      isSecret: true,
    },
  });
  return { ...invitationView({ ...row, acceptedAt: null, revokedAt: null }, now), role: input.role };
}

export async function listResellerInvitations(
  deps: Pick<Deps, "db" | "now">,
  reseller: { vendorId: string; id: string },
) {
  const rows = await deps.db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.vendorId, reseller.vendorId),
        eq(invitations.resellerId, reseller.id),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  const now = deps.now();
  return rows.map((row) => ({ ...invitationView(row, now), role: row.resellerRole as ResellerMemberRole }));
}

export async function revokeResellerInvitation(
  tx: Tx,
  reseller: { vendorId: string; id: string },
  invitationId: string,
  at: Date,
) {
  const [row] = await tx
    .update(invitations)
    .set({ revokedAt: at })
    .where(
      and(
        eq(invitations.vendorId, reseller.vendorId),
        eq(invitations.resellerId, reseller.id),
        eq(invitations.id, invitationId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .returning({ id: invitations.id });
  if (!row) {
    throw new AppError("not_found", defineMessage("invitation not found"));
  }
}

export async function revokeInvitation(deps: Pick<Deps, "db" | "now">, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(invitations)
      .set({ revokedAt: now })
      .where(
        and(
          eq(invitations.vendorId, principal.vendorId),
          eq(invitations.id, id),
          isNull(invitations.resellerId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      )
      .returning({ id: invitations.id, role: invitations.role });
    if (!row) {
      throw new AppError("not_found", defineMessage("invitation not found"));
    }
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      { action: "invitation.revoked", vendorId: principal.vendorId, at: now, data: { invitationId: row.id } },
    );
  });
  return { status: true as const };
}

async function pendingByToken(tx: Tx | Deps["db"], token: string, now: Date, lock: boolean) {
  if (!token.startsWith(INVITATION_PREFIX)) {
    return null;
  }
  const query = tx
    .select({ invitation: invitations, vendorName: vendors.name, resellerName: resellers.name })
    .from(invitations)
    .innerJoin(vendors, eq(vendors.id, invitations.vendorId))
    .leftJoin(resellers, and(eq(resellers.vendorId, invitations.vendorId), eq(resellers.id, invitations.resellerId)))
    .where(
      and(
        eq(invitations.tokenHash, hashSecret(token)),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, now),
      ),
    );
  const [found] = lock ? await query.for("update", { of: invitations }) : await query;
  return found ?? null;
}

export async function lookupInvitation(deps: Pick<Deps, "db" | "now">, token: string, ip: string) {
  const limit = await perMinute(deps.db, "invitations.lookupPerIpPerMinute");
  await enforceRateLimit(deps.db, `invitations:lookup:${rateLimitAddress(ip)}`, limit, deps.now());
  const found = await pendingByToken(deps.db, token, deps.now(), false);
  if (!found) {
    throw new AppError("invalid_invitation", INVALID_INVITATION);
  }
  const [user] = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, found.invitation.email));
  return {
    email: found.invitation.email,
    role: found.invitation.role,
    vendorName: found.resellerName ?? found.vendorName,
    expiresAt: found.invitation.expiresAt.toISOString(),
    hasAccount: Boolean(user),
  };
}

export async function consumeInvitation(tx: Tx, token: string, now: Date) {
  const found = await pendingByToken(tx, token, now, true);
  if (!found) {
    throw new AppError("invalid_invitation", INVALID_INVITATION);
  }
  await tx.update(invitations).set({ acceptedAt: now }).where(eq(invitations.id, found.invitation.id));
  return found.invitation;
}

export async function consumePendingInvitationFor(tx: Tx, vendorId: string, email: string, now: Date) {
  const [found] = await tx
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.vendorId, vendorId),
        isNull(invitations.resellerId),
        sql`lower(${invitations.email}) = ${email.toLowerCase()}`,
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, now),
      ),
    )
    .for("update");
  if (!found) {
    return null;
  }
  await tx.update(invitations).set({ acceptedAt: now }).where(eq(invitations.id, found.id));
  return found;
}

export async function revokeInvitationsSentBy(tx: Tx, vendorId: string, userId: string, at: Date) {
  const revoked = await tx
    .update(invitations)
    .set({ revokedAt: at })
    .where(
      and(
        eq(invitations.vendorId, vendorId),
        eq(invitations.invitedBy, userId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .returning({ id: invitations.id });
  return revoked.length;
}

export async function revokeInvitationsAboveRole(tx: Tx, vendorId: string, userId: string, role: Role, at: Date) {
  if (role === "owner") {
    return 0;
  }
  const revoked = await tx
    .update(invitations)
    .set({ revokedAt: at })
    .where(
      and(
        eq(invitations.vendorId, vendorId),
        eq(invitations.invitedBy, userId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        role === "admin" ? eq(invitations.role, "owner") : undefined,
      ),
    )
    .returning({ id: invitations.id });
  return revoked.length;
}
