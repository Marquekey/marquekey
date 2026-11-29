import { authPolicies } from "@marquekey/db/auth-policies";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { passkeys } from "@marquekey/db/passkeys";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { and, eq, ne, sql } from "drizzle-orm";
import { revokeApiKeysOf } from "../api-keys/api-keys.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { isSessionWithinPolicy, sessionWithinPolicy } from "../auth-policies/auth-policies.service.ts";
import { findUsableGrant } from "../break-glass/break-glass.service.ts";
import { assertWithinPlan } from "../cloud-plans/cloud-plans.limits.ts";
import { assertNotResellerMember, joinReseller } from "../enterprise/resellers/resellers.members.ts";
import { deleteGrantsOfSubject } from "../enterprise/roles/roles.grants.ts";
import type { Actor, BaseDeps, Deps, Principal, Session, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { type AccessDeps, identityExtensions } from "../infra/identity.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import type { SessionMembership } from "../infra/session-membership.ts";
import { instanceSetting } from "../infra/settings.ts";
import {
  assertCanGrantRole,
  consumeInvitation,
  revokeInvitationsAboveRole,
  revokeInvitationsSentBy,
} from "../invitations/invitations.service.ts";
import { hasPasskey } from "../passkeys/passkeys.service.ts";
import { assertOperatorReauthenticated, assertOwnerProof, revokeVendorSessions } from "../sessions/sessions.service.ts";
import {
  demoteOtherOperators,
  insertUserWithPassword,
  normalizeEmail,
  setInstanceOperator,
} from "../users/users.service.ts";

const MEMBERSHIPS_ORDER: Keyset = { sort: memberships.createdAt, id: memberships.id, direction: "asc" };

const USER_NOT_FOUND = defineMessage("user not found");

const NEWER_SIGN_IN = defineMessage("this vendor needs a newer sign-in; sign in again");

export async function assertWithinVendorPolicies(deps: BaseDeps, session: Session) {
  const vendorIds = session.vendorId
    ? [session.vendorId]
    : (
        await deps.db
          .select({ vendorId: memberships.vendorId })
          .from(memberships)
          .where(eq(memberships.userId, session.userId))
          .union(
            deps.db
              .select({ vendorId: resellerMembers.vendorId })
              .from(resellerMembers)
              .where(eq(resellerMembers.userId, session.userId)),
          )
      ).map((row) => row.vendorId);
  for (const vendorId of vendorIds) {
    if (!(await isSessionWithinPolicy(deps, vendorId, session))) {
      throw new AppError("unauthenticated", NEWER_SIGN_IN);
    }
  }
}

export async function assertSignInAllowed(deps: AccessDeps, email: string) {
  const [person] = await deps.db
    .select({ id: users.id, email: users.email, isInstanceOperator: users.isInstanceOperator })
    .from(users)
    .where(eq(users.email, email));
  const rows = !person || person.isInstanceOperator ? [] : await sessionMembershipsOf(deps.db, person.id);
  const extensions = rows.length > 0 ? await identityExtensions() : [];
  const ownMethod = { authMethod: "password" as const, ssoConnectionId: null, user: { email: person?.email ?? email } };
  let refusal: AppError | null = null;
  for (const row of rows) {
    try {
      for (const extension of extensions) {
        await extension.assertSessionAccess(deps, ownMethod, {
          vendorId: row.vendorId,
          role: row.kind === "vendor" ? (row.role as Role) : null,
          ssoRequired: row.ssoRequired,
        });
      }
      return;
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "sso_required") {
        throw error;
      }
      refusal ??= error;
    }
  }
  if (refusal) {
    throw refusal;
  }
}

async function onlyVendorOf(deps: BaseDeps): Promise<string | null> {
  const found = await deps.db.select({ id: vendors.id }).from(vendors).where(isNotDeletedVendor).limit(2);
  return found.length === 1 ? (found[0]?.id ?? null) : null;
}

export async function sessionMembershipsOf(db: BaseDeps["db"], userId: string): Promise<SessionMembership[]> {
  const policy = {
    sessionMaxAgeHours: authPolicies.sessionMaxAgeHours,
    sessionIdleMinutes: authPolicies.sessionIdleMinutes,
    ssoRequired: sql<boolean>`coalesce(${authPolicies.ssoRequired}, false)`.as("sso_required"),
  };
  const rows = await db
    .select({
      kind: sql<SessionMembership["kind"]>`'vendor'`.as("kind"),
      vendorId: memberships.vendorId,
      resellerId: sql<string | null>`null::text`.as("reseller_id"),
      role: sql<string>`${memberships.role}`.as("role"),
      isVendorCreator: memberships.isVendorCreator,
      ...policy,
    })
    .from(memberships)
    .leftJoin(authPolicies, eq(authPolicies.vendorId, memberships.vendorId))
    .where(eq(memberships.userId, userId))
    .unionAll(
      db
        .select({
          kind: sql<SessionMembership["kind"]>`'reseller'`.as("kind"),
          vendorId: resellerMembers.vendorId,
          resellerId: sql<string | null>`${resellerMembers.resellerId}`.as("reseller_id"),
          role: sql<string>`${resellerMembers.role}`.as("role"),
          isVendorCreator: sql<boolean>`false`.as("is_vendor_creator"),
          ...policy,
        })
        .from(resellerMembers)
        .leftJoin(authPolicies, eq(authPolicies.vendorId, resellerMembers.vendorId))
        .where(eq(resellerMembers.userId, userId)),
    );
  return rows;
}

function singleVendorAmong(rows: readonly SessionMembership[]): string | null {
  const vendorRows = rows.filter((row) => row.kind === "vendor");
  return vendorRows.length === 1 ? (vendorRows[0]?.vendorId ?? null) : null;
}

export async function vendorAccessOf(deps: Deps, session: Session, known?: readonly SessionMembership[]) {
  const rows = known ?? (await sessionMembershipsOf(deps.db, session.userId));
  const vendorId =
    session.vendorId ?? singleVendorAmong(rows) ?? (session.user.isInstanceOperator ? await onlyVendorOf(deps) : null);
  if (!vendorId) {
    throw new AppError("forbidden", defineMessage("you are not a member of a vendor"));
  }
  const found = rows.find((row) => row.kind === "vendor" && row.vendorId === vendorId);
  const membership = found ? { ...found, role: found.role as Role } : undefined;
  const grant = membership ? null : await findUsableGrant(deps, session);
  if (!membership && !grant) {
    throw new AppError("forbidden", defineMessage("you are not a member of this vendor"));
  }
  const withinPolicy = membership
    ? sessionWithinPolicy(
        {
          sessionMaxAgeHours: membership.sessionMaxAgeHours ?? null,
          sessionIdleMinutes: membership.sessionIdleMinutes ?? null,
        },
        session,
        deps.now(),
      )
    : await isSessionWithinPolicy(deps, vendorId, session);
  if (!withinPolicy) {
    throw new AppError("unauthenticated", NEWER_SIGN_IN);
  }
  if (membership) {
    for (const extension of await identityExtensions()) {
      await extension.assertSessionAccess(deps, session, {
        vendorId,
        role: membership.role,
        ssoRequired: membership.ssoRequired,
      });
    }
  }
  const role: Role = membership?.role ?? "admin";
  return {
    vendorId,
    role,
    isVendorCreator: membership?.isVendorCreator ?? false,
    breakGlass: grant ? { id: grant.id, level: grant.level } : null,
  };
}

export async function insertMembership(tx: Tx, values: typeof memberships.$inferInsert): Promise<boolean> {
  const inserted = await tx.insert(memberships).values(values).onConflictDoNothing().returning({ id: memberships.id });
  return inserted.length > 0;
}

function userView(row: {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: Role;
  twoFactorEnabled: boolean;
  hasPasskey: boolean;
  isInstanceOperator: boolean;
  createdAt: Date;
}) {
  return {
    id: row.id,
    userId: row.userId,
    email: row.email,
    name: row.name,
    role: row.role,
    twoFactorEnabled: row.twoFactorEnabled,
    hasPasskey: row.hasPasskey,
    isInstanceOperator: row.isInstanceOperator,
    createdAt: row.createdAt.toISOString(),
  };
}

const USER_COLUMNS = {
  id: memberships.id,
  userId: memberships.userId,
  email: users.email,
  name: users.name,
  role: memberships.role,
  twoFactorEnabled: users.twoFactorEnabled,
  hasPasskey: sql<boolean>`exists (select 1 from ${passkeys} where ${passkeys.userId} = ${users.id})`,
  isInstanceOperator: users.isInstanceOperator,
  createdAt: memberships.createdAt,
};

export async function listUsers(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "mem_");
  const rows = await deps.db
    .select(USER_COLUMNS)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.vendorId, principal.vendorId), afterPosition(window, MEMBERSHIPS_ORDER)))
    .orderBy(...orderOf(MEMBERSHIPS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), userView);
}

async function lockOwners(tx: Tx, vendorId: string) {
  return tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.role, "owner")))
    .for("update");
}

async function actingRole(tx: Tx, principal: Principal): Promise<Role | null> {
  if (principal.breakGlass) {
    return principal.role;
  }
  const [actor] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, principal.userId)))
    .for("update");
  return actor?.role ?? null;
}

async function lockTarget(tx: Tx, principal: Principal, id: string) {
  const role = await actingRole(tx, principal);
  if (role !== "owner" && role !== "admin") {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
  const [target] = await tx
    .select(USER_COLUMNS)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.id, id)))
    .for("update", { of: memberships });
  if (!target) {
    throw new AppError("not_found", USER_NOT_FOUND);
  }
  if (target.userId === principal.userId) {
    throw new AppError("forbidden", defineMessage("ask another owner or admin to change your own membership"));
  }
  if (target.role === "owner" && role !== "owner") {
    throw new AppError("forbidden", defineMessage("only an owner can change or remove another owner"));
  }
  return { target, role };
}

async function assertNotLastOperator(tx: Tx, userId: string) {
  const operators = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isInstanceOperator, true), ne(users.id, userId)))
    .limit(1);
  if (operators.length === 0) {
    throw new AppError("last_operator", defineMessage("transfer the operator of the instance to someone else first"));
  }
}

export async function updateUserRole(deps: Deps, principal: Principal, id: string, role: Role) {
  await assertCanGrantRole(deps, principal, role);
  if (role === "owner") {
    await assertOwnerProof(deps, principal);
  }
  return deps.db.transaction(async (tx) => {
    const owners = await lockOwners(tx, principal.vendorId);
    const { target, role: actorRole } = await lockTarget(tx, principal, id);
    if (role === "owner" && actorRole !== "owner") {
      throw new AppError("forbidden", defineMessage("only an owner can make someone an owner"));
    }
    if (target.role === role) {
      return userView(target);
    }
    if (target.role === "owner") {
      await assertOwnerProof(deps, principal, tx);
    }
    if (target.role === "owner" && owners.length <= 1) {
      throw new AppError("last_owner", defineMessage("this vendor needs at least one owner"));
    }
    if (target.isInstanceOperator && role !== "owner") {
      await assertNotLastOperator(tx, target.userId);
    }
    await tx.update(memberships).set({ role }).where(eq(memberships.id, target.id));
    const revokedInvitations = await revokeInvitationsAboveRole(
      tx,
      principal.vendorId,
      target.userId,
      role,
      deps.now(),
    );
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "user.role_changed",
        vendorId: principal.vendorId,
        at: deps.now(),
        data: { userId: target.userId, from: target.role, to: role, invitations: revokedInvitations },
      },
    );
    return userView({ ...target, role });
  });
}

export async function transferOwnership(deps: BaseDeps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  return deps.db.transaction(async (tx) => {
    await lockOwners(tx, principal.vendorId);
    const { target, role: actorRole } = await lockTarget(tx, principal, id);
    if (actorRole !== "owner") {
      throw new AppError("forbidden", defineMessage("only an owner can give the ownership of the vendor"));
    }
    const [actor] = await tx
      .select(USER_COLUMNS)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, principal.userId)));
    if (!actor) {
      throw new AppError("not_found", USER_NOT_FOUND);
    }
    if (actor.isInstanceOperator) {
      await assertNotLastOperator(tx, actor.userId);
    }
    const now = deps.now();
    const changes = [
      { member: target, to: "owner" as const },
      { member: actor, to: "admin" as const },
    ];
    for (const { member, to } of changes) {
      if (member.role === to) {
        continue;
      }
      await tx.update(memberships).set({ role: to }).where(eq(memberships.id, member.id));
      const invitations = await revokeInvitationsAboveRole(tx, principal.vendorId, member.userId, to, now);
      await recordEvent(
        tx,
        { type: "user", id: principal.userId },
        {
          action: "user.role_changed",
          vendorId: principal.vendorId,
          at: now,
          data: { userId: member.userId, from: member.role, to, invitations, via: "ownership_transfer" },
        },
      );
    }
    return userView({ ...target, role: "owner" });
  });
}

export async function removeUser(deps: BaseDeps, principal: Principal, id: string) {
  await deps.db.transaction(async (tx) => {
    const owners = await lockOwners(tx, principal.vendorId);
    const { target } = await lockTarget(tx, principal, id);
    if (target.role === "owner") {
      await assertOwnerProof(deps, principal, tx);
    }
    if (target.role === "owner" && owners.length <= 1) {
      throw new AppError("last_owner", defineMessage("this vendor needs at least one owner"));
    }
    if (target.isInstanceOperator) {
      await assertNotLastOperator(tx, target.userId);
    }
    const now = deps.now();
    const invitations = await revokeInvitationsSentBy(tx, principal.vendorId, target.userId, now);
    const apiKeys = await revokeApiKeysOf(tx, principal.vendorId, target.userId, now);
    const grants = await deleteGrantsOfSubject(tx, {
      vendorId: principal.vendorId,
      subjectKind: "user",
      subjectId: target.userId,
    });
    await tx.delete(memberships).where(eq(memberships.id, target.id));
    const [elsewhere] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, target.userId))
      .limit(1);
    const sessions = await revokeVendorSessions(tx, principal.vendorId, target.userId, Boolean(elsewhere));
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "user.removed",
        vendorId: principal.vendorId,
        at: now,
        data: { userId: target.userId, role: target.role, sessions, invitations, apiKeys, grants: grants.length },
      },
    );
  });
  return { status: true as const };
}

export async function acceptInvitation(
  deps: BaseDeps,
  session: Session | null,
  input: { token: string; name?: string | undefined; password?: string | undefined },
) {
  const minLength = await instanceSetting(deps.db, "auth.passwordMinLength");
  if (!session && (input.password === undefined || input.password.length < minLength)) {
    throw new AppError(
      "invalid_request",
      defineMessage("password: use at least {minLength} characters"),
      {
        minLength,
      },
      { setting: "password" },
    );
  }
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const invitation = await consumeInvitation(tx, input.token, now);
    await withVendor({ ...deps, db: tx }, invitation.vendorId);
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, invitation.email));
    if (session && session.user.email !== invitation.email) {
      throw new AppError("forbidden", defineMessage("this invitation is for another email address"));
    }
    if (!session && existing) {
      throw new AppError("user_exists", defineMessage("sign in with {email} and open the invitation again"), {
        email: invitation.email,
      });
    }
    const userId =
      session?.userId ??
      (await insertUserWithPassword(tx, {
        email: invitation.email,
        name: input.name?.trim() || invitation.email,
        password: input.password ?? "",
        at: now,
      }));
    if (invitation.resellerId !== null && invitation.resellerRole !== null) {
      await joinReseller(
        tx,
        { vendorId: invitation.vendorId, resellerId: invitation.resellerId },
        { userId, role: invitation.resellerRole, at: now },
      );
      return { userId, email: invitation.email, vendorId: invitation.vendorId, role: invitation.role };
    }
    await assertNotResellerMember(tx, invitation.vendorId, userId);
    await assertWithinPlan(tx, { vendorId: invitation.vendorId, limit: "users", exceptUserId: userId }, now);
    const isJoined = await insertMembership(tx, {
      id: newId("mem_", now),
      vendorId: invitation.vendorId,
      userId,
      role: invitation.role,
      createdAt: now,
    });
    if (isJoined) {
      await recordEvent(
        tx,
        { type: "user", id: userId },
        { action: "user.joined", vendorId: invitation.vendorId, at: now, data: { userId, role: invitation.role } },
      );
    }
    return { userId, email: invitation.email, vendorId: invitation.vendorId, role: invitation.role };
  });
}

async function recordOperatorChange(
  tx: Tx,
  at: Date,
  actor: Actor,
  targetId: string,
  data: { from: string | null; to: string; via?: "admin" },
) {
  const rows = await tx
    .select({ vendorId: memberships.vendorId })
    .from(memberships)
    .where(eq(memberships.userId, targetId));
  for (const { vendorId } of rows) {
    await recordEvent(tx, actor, { action: "user.operator_changed", vendorId, at, data });
  }
}

export async function transferOperator(deps: BaseDeps, session: Session, userId: string) {
  await assertOperatorReauthenticated(deps, session);
  await deps.db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: users.id, twoFactorEnabled: users.twoFactorEnabled })
      .from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.role, "owner")))
      .where(and(eq(users.id, userId), ne(users.id, session.userId)))
      .limit(1)
      .for("update", { of: users });
    if (!target) {
      throw new AppError("not_found", USER_NOT_FOUND);
    }
    const passkey = await hasPasskey(tx, target.id);
    if (!target.twoFactorEnabled && !passkey) {
      throw new AppError(
        "second_factor_required",
        defineMessage("the new operator needs a second factor; ask them to set one up first"),
      );
    }
    await setInstanceOperator(tx, session.userId, false, deps.now());
    await setInstanceOperator(tx, target.id, true, deps.now());
    await recordOperatorChange(tx, deps.now(), { type: "user", id: session.userId }, target.id, {
      from: session.userId,
      to: target.id,
    });
  });
  return { status: true as const };
}

export async function setOperatorFromConsole(deps: BaseDeps, email: string) {
  const normalized = normalizeEmail(email);
  return deps.db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: users.id, email: users.email, isOperator: users.isInstanceOperator })
      .from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.role, "owner")))
      .where(eq(users.email, normalized))
      .limit(1)
      .for("update", { of: users });
    if (!target) {
      throw new AppError("not_found", defineMessage("no owner has the email {email}"), { email: normalized });
    }
    if (target.isOperator) {
      return { email: target.email, isChanged: false };
    }
    const previous = await demoteOtherOperators(tx, target.id, deps.now());
    await setInstanceOperator(tx, target.id, true, deps.now());
    await recordOperatorChange(tx, deps.now(), { type: "system" }, target.id, {
      from: previous[0]?.id ?? null,
      to: target.id,
      via: "admin",
    });
    return { email: target.email, isChanged: true };
  });
}
