import { type ResellerMemberRole, resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { resellers } from "@marquekey/db/resellers";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import {
  inviteToReseller,
  listResellerInvitations,
  revokeResellerInvitation,
} from "../../invitations/invitations.service.ts";
import { normalizeEmail } from "../../users/users.service.ts";
import { ownedReseller, type ResellerRow, resellerScope } from "./resellers.service.ts";

function memberView(row: { userId: string; email: string; name: string; role: ResellerMemberRole; createdAt: Date }) {
  return {
    userId: row.userId,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
  };
}

async function membersOf(db: Deps["db"] | Tx, reseller: ResellerRow) {
  return db
    .select({
      userId: resellerMembers.userId,
      email: users.email,
      name: users.name,
      role: resellerMembers.role,
      createdAt: resellerMembers.createdAt,
    })
    .from(resellerMembers)
    .innerJoin(users, eq(users.id, resellerMembers.userId))
    .where(and(eq(resellerMembers.vendorId, reseller.vendorId), eq(resellerMembers.resellerId, reseller.id)))
    .orderBy(asc(resellerMembers.createdAt), asc(resellerMembers.userId));
}

export async function listResellerMembers(deps: Deps, principal: Principal, id: string) {
  const reseller = await ownedReseller(deps.db, principal, id);
  return { data: (await membersOf(deps.db, reseller)).map(memberView), nextCursor: null };
}

function memberTaken() {
  return new AppError(
    "reseller_member_taken",
    defineMessage("this person already belongs to the vendor or to another reseller of this mode"),
  );
}

async function assertFreeForReseller(tx: Tx, reseller: ResellerRow, userId: string) {
  const [vendorMember] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.vendorId, reseller.vendorId), eq(memberships.userId, userId)));
  const [otherReseller] = await tx
    .select({ id: resellerMembers.resellerId })
    .from(resellerMembers)
    .innerJoin(
      resellers,
      and(eq(resellers.vendorId, resellerMembers.vendorId), eq(resellers.id, resellerMembers.resellerId)),
    )
    .where(
      and(
        eq(resellerMembers.vendorId, reseller.vendorId),
        eq(resellerMembers.userId, userId),
        eq(resellers.mode, reseller.mode),
        ne(resellerMembers.resellerId, reseller.id),
      ),
    );
  if (vendorMember || otherReseller) {
    throw memberTaken();
  }
}

export async function assertNotResellerMember(tx: Tx, vendorId: string, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`reseller-members:${vendorId}:${userId}`}))`);
  const [member] = await tx
    .select({ resellerId: resellerMembers.resellerId })
    .from(resellerMembers)
    .where(and(eq(resellerMembers.vendorId, vendorId), eq(resellerMembers.userId, userId)))
    .limit(1);
  if (member) {
    throw memberTaken();
  }
}

function assertTenantReseller(reseller: ResellerRow) {
  if (reseller.topology !== "tenant") {
    throw new AppError(
      "invalid_request",
      defineMessage("a reseller with its own server has no users in this server; it works with its exchange token"),
    );
  }
}

export async function joinReseller(
  tx: Tx,
  target: { vendorId: string; resellerId: string },
  member: { userId: string; role: ResellerMemberRole; at: Date },
) {
  const [reseller] = await tx
    .select()
    .from(resellers)
    .where(and(eq(resellers.vendorId, target.vendorId), eq(resellers.id, target.resellerId)))
    .for("update");
  if (!reseller) {
    throw new AppError("not_found", defineMessage("reseller not found"));
  }
  assertTenantReseller(reseller);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`reseller-members:${reseller.vendorId}:${member.userId}`}))`,
  );
  await assertFreeForReseller(tx, reseller, member.userId);
  await tx
    .insert(resellerMembers)
    .values({
      vendorId: reseller.vendorId,
      resellerId: reseller.id,
      userId: member.userId,
      role: member.role,
      createdAt: member.at,
    })
    .onConflictDoUpdate({ target: [resellerMembers.resellerId, resellerMembers.userId], set: { role: member.role } });
  await recordEvent(
    tx,
    { type: "user", id: member.userId },
    {
      action: "reseller.updated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: member.at,
      data: { resellerId: reseller.id, changed: ["members"], memberUserId: member.userId, role: member.role },
    },
  );
}

export async function addResellerMember(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { email: string; role: ResellerMemberRole },
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    assertTenantReseller(reseller);
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, normalizeEmail(input.email)), isNull(users.deactivatedAt)));
    if (!user) {
      throw new AppError("not_found", defineMessage("user not found"));
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`reseller-members:${reseller.vendorId}:${user.id}`}))`,
    );
    await assertFreeForReseller(tx, reseller, user.id);
    await tx
      .insert(resellerMembers)
      .values({
        vendorId: reseller.vendorId,
        resellerId: reseller.id,
        userId: user.id,
        role: input.role,
        createdAt: now,
      })
      .onConflictDoUpdate({ target: [resellerMembers.resellerId, resellerMembers.userId], set: { role: input.role } });
    await recordForPrincipal(tx, principal, {
      action: "reseller.updated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: now,
      data: { resellerId: reseller.id, changed: ["members"], memberUserId: user.id, role: input.role },
    });
    const members = await membersOf(tx, reseller);
    const added = members.find((member) => member.userId === user.id);
    if (!added) {
      throw new Error("the reseller member was not stored");
    }
    return memberView(added);
  });
}

export async function removeResellerMember(deps: Deps, principal: Principal, id: string, userId: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    const removed = await tx
      .delete(resellerMembers)
      .where(
        and(
          eq(resellerMembers.vendorId, reseller.vendorId),
          eq(resellerMembers.resellerId, reseller.id),
          eq(resellerMembers.userId, userId),
        ),
      )
      .returning({ userId: resellerMembers.userId });
    if (removed.length === 0) {
      throw new AppError("not_found", defineMessage("user not found"));
    }
    await recordForPrincipal(tx, principal, {
      action: "reseller.updated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: now,
      data: { resellerId: reseller.id, changed: ["members"], memberUserId: userId, role: null },
    });
    return { status: true as const };
  });
}

export async function inviteResellerMember(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { email: string; role: ResellerMemberRole },
) {
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    assertTenantReseller(reseller);
    return inviteToReseller(tx, deps, {
      ...resellerScope(reseller),
      mailMode: testOrLive(reseller.mode),
      resellerId: reseller.id,
      resellerName: reseller.name,
      email: input.email,
      role: input.role,
      invitedBy: principal.resellerId === null ? principal.userId : null,
      actor: principalActor(principal),
    });
  });
}

export async function listInvitationsOfReseller(deps: Deps, principal: Principal, id: string) {
  const reseller = await ownedReseller(deps.db, principal, id);
  return { data: await listResellerInvitations(deps, reseller), nextCursor: null };
}

export async function revokeInvitationOfReseller(deps: Deps, principal: Principal, id: string, invitationId: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    await revokeResellerInvitation(tx, reseller, invitationId, now);
    await recordForPrincipal(tx, principal, {
      action: "invitation.revoked",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: now,
      data: { invitationId },
    });
  });
  return { status: true as const };
}
