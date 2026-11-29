import { scimUsers } from "@marquekey/db/enterprise/scim";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, count, eq, ne, type SQL, sql } from "drizzle-orm";
import { revokeApiKeysOf } from "../../api-keys/api-keys.service.ts";
import { recordEvent } from "../../audit/audit.service.ts";
import { capabilityLimit, limitReachedInTransaction } from "../../capabilities/capabilities.service.ts";
import { assertWithinPlan } from "../../cloud-plans/cloud-plans.limits.ts";
import type { BaseDeps, Deps, ScimPrincipal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { revokeInvitationsSentBy } from "../../invitations/invitations.service.ts";
import { insertMembership } from "../../members/members.service.ts";
import { revokeUserSessions, revokeVendorSessions } from "../../sessions/sessions.service.ts";
import { insertSsoUser, parseEmailAddress, takeOverUnverifiedUser } from "../../users/users.service.ts";
import { assertNotResellerMember } from "../resellers/resellers.members.ts";
import { deleteGrantsOfSubject } from "../roles/roles.grants.ts";
import { ssoSeatsUsedBeyond } from "../sso/sso.seats.ts";
import {
  SCIM_LIST_SCHEMA,
  SCIM_USER_SCHEMA,
  ScimBooleanSchema,
  type ScimPatch,
  type ScimUserInput,
} from "./scim.schemas.ts";
import {
  assertScimLicensed,
  attributeHandler,
  lockScimScope,
  parseScimFilter,
  type ScimScope,
  scimBaseUrl,
  scimConflict,
  scimInvalidValue,
  scimPage,
  scimStringValue,
} from "./scim.service.ts";

const MAX_NAME_LENGTH = 200;
const CORE_USER_PREFIX = `${SCIM_USER_SCHEMA.toLowerCase()}:`;
const NOT_FOUND = defineMessage("user not found");

interface DesiredUser {
  email: string;
  name: string;
  givenName: string;
  familyName: string;
  externalId: string | null;
  active: boolean;
}

const COLUMNS = {
  id: scimUsers.id,
  userId: scimUsers.userId,
  ssoConnectionId: scimUsers.ssoConnectionId,
  externalId: scimUsers.externalId,
  displayName: scimUsers.displayName,
  createdAt: scimUsers.createdAt,
  updatedAt: scimUsers.updatedAt,
  email: users.email,
  userName: users.name,
  provisionedByConnectionId: users.provisionedByConnectionId,
  isInstanceOperator: users.isInstanceOperator,
  role: memberships.role,
};

function directory(db: BaseDeps["db"], vendorId: string) {
  return db
    .select(COLUMNS)
    .from(scimUsers)
    .innerJoin(users, eq(users.id, scimUsers.userId))
    .leftJoin(memberships, and(eq(memberships.vendorId, scimUsers.vendorId), eq(memberships.userId, scimUsers.userId)))
    .where(eq(scimUsers.vendorId, vendorId))
    .$dynamic();
}

type Row = Awaited<ReturnType<typeof findUser>>;

async function findUser(db: BaseDeps["db"], vendorId: string, id: string, lock = false) {
  const query = directory(db, vendorId).where(and(eq(scimUsers.vendorId, vendorId), eq(scimUsers.id, id)));
  const [row] = lock ? await query.for("update", { of: scimUsers }) : await query;
  if (!row) {
    throw new AppError("not_found", NOT_FOUND);
  }
  return row;
}

function toScimUser(
  publicUrl: string,
  row: Pick<Row, "id" | "externalId" | "displayName" | "email" | "createdAt" | "updatedAt" | "role">,
) {
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: row.id,
    ...(row.externalId ? { externalId: row.externalId } : {}),
    userName: row.email,
    name: { formatted: row.displayName },
    displayName: row.displayName,
    emails: [{ value: row.email, type: "work", primary: true }],
    active: row.role !== null,
    meta: {
      resourceType: "User",
      created: row.createdAt.toISOString(),
      lastModified: row.updatedAt.toISOString(),
      location: `${scimBaseUrl(publicUrl)}/Users/${row.id}`,
    },
  };
}

function normalizedUserName(userName: string): string {
  const email = parseEmailAddress(userName);
  if (!email) {
    throw scimInvalidValue("userName must be an email address");
  }
  return email;
}

function nameFromInput(input: ScimUserInput): string | null {
  const formatted = input.name?.formatted?.trim();
  const joined = [input.name?.givenName?.trim(), input.name?.familyName?.trim()].filter(Boolean).join(" ");
  const name = formatted || joined || input.displayName?.trim();
  return name ? name.slice(0, MAX_NAME_LENGTH) : null;
}

async function assertExternalIdFree(tx: Tx, vendorId: string, externalId: string | null, scimUserId: string) {
  if (!externalId) {
    return;
  }
  const [taken] = await tx
    .select({ id: scimUsers.id })
    .from(scimUsers)
    .where(and(eq(scimUsers.vendorId, vendorId), eq(scimUsers.externalId, externalId), ne(scimUsers.id, scimUserId)));
  if (taken) {
    throw scimConflict("another user of this vendor has this externalId", "uniqueness");
  }
}

async function ownsProfile(
  tx: Tx,
  user: { id: string; provisionedByConnectionId: string | null },
  principal: ScimPrincipal,
) {
  if (user.provisionedByConnectionId !== principal.ssoConnectionId) {
    return false;
  }
  const [elsewhere] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.userId, user.id), ne(memberships.vendorId, principal.vendorId)))
    .limit(1);
  return elsewhere === undefined;
}

function assertWritable(principal: ScimPrincipal, row: Pick<Row, "ssoConnectionId">) {
  if (row.ssoConnectionId !== principal.ssoConnectionId) {
    throw scimConflict("SCIM changes only the members provisioned by the connection of this token", "mutability");
  }
}

async function lockEmail(tx: Tx, email: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`sso-admission:${email}`}, 0))`);
}

export async function listScimUsers(
  deps: Deps,
  principal: ScimPrincipal,
  query: { filter?: string | undefined; startIndex?: number | undefined; count?: number | undefined },
) {
  const { startIndex, pageSize } = scimPage(query);
  let match: SQL | undefined;
  if (query.filter !== undefined) {
    const { attribute, value } = parseScimFilter(query.filter);
    if (attribute === "username" || attribute === "emails.value") {
      match = eq(users.email, parseEmailAddress(value) ?? "");
    } else if (attribute === "externalid") {
      match = eq(scimUsers.externalId, value);
    } else {
      throw new AppError(
        "invalid_request",
        defineMessage('filter supports userName eq "...", externalId eq "..." and emails.value eq "..."'),
        {},
        { scimType: "invalidFilter" },
      );
    }
  }
  const where = and(eq(scimUsers.vendorId, principal.vendorId), match);
  const [total] = await deps.db
    .select({ total: count() })
    .from(scimUsers)
    .innerJoin(users, eq(users.id, scimUsers.userId))
    .where(where);
  const rows =
    pageSize === 0
      ? []
      : await directory(deps.db, principal.vendorId)
          .where(where)
          .orderBy(asc(scimUsers.createdAt), asc(scimUsers.id))
          .offset(startIndex - 1)
          .limit(pageSize);
  return {
    schemas: [SCIM_LIST_SCHEMA],
    totalResults: total?.total ?? 0,
    startIndex,
    itemsPerPage: rows.length,
    Resources: rows.map((row) => toScimUser(deps.config.MARQUEKEY_PUBLIC_URL, row)),
  };
}

export async function getScimUser(deps: Deps, principal: ScimPrincipal, id: string) {
  return toScimUser(deps.config.MARQUEKEY_PUBLIC_URL, await findUser(deps.db, principal.vendorId, id));
}

async function offboard(tx: Tx, principal: ScimPrincipal, target: Row, at: Date, action: "deactivated" | "removed") {
  if (target.role === "owner") {
    throw scimConflict("SCIM cannot deactivate or remove the owner of the vendor", "mutability");
  }
  if (target.isInstanceOperator) {
    throw scimConflict("SCIM cannot deactivate or remove the operator of the instance", "mutability");
  }
  if (target.role === null) {
    return;
  }
  const invitations = await revokeInvitationsSentBy(tx, principal.vendorId, target.userId, at);
  const apiKeys = await revokeApiKeysOf(tx, principal.vendorId, target.userId, at);
  const grants = await deleteGrantsOfSubject(tx, {
    vendorId: principal.vendorId,
    subjectKind: "user",
    subjectId: target.userId,
  });
  await tx
    .delete(memberships)
    .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, target.userId)));
  const [elsewhere] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(eq(memberships.userId, target.userId))
    .limit(1);
  const sessions = await revokeVendorSessions(tx, principal.vendorId, target.userId, elsewhere !== undefined);
  await recordEvent(
    tx,
    { type: "system" },
    {
      action: "scim.user_deprovisioned",
      vendorId: principal.vendorId,
      at,
      data: {
        action,
        scimTokenId: principal.id,
        scimUserId: target.id,
        userId: target.userId,
        email: target.email,
        sessions,
        invitations,
        apiKeys,
        grants: grants.length,
      },
    },
  );
}

async function admit(tx: Tx, deps: Deps, principal: ScimPrincipal, userId: string, at: Date) {
  await assertWithinPlan(tx, { vendorId: principal.vendorId, limit: "users", exceptUserId: userId }, at);
  const scoped = { ...deps, db: tx };
  const limit = await capabilityLimit(scoped, "sso.users", principal.vendorId);
  const used = limit === null ? null : await ssoSeatsUsedBeyond(tx, principal.vendorId, userId, limit);
  await assertNotResellerMember(tx, principal.vendorId, userId);
  if (limit !== null && used !== null) {
    throw await limitReachedInTransaction(
      scoped,
      { vendorId: principal.vendorId, limitKey: "sso.users", used, actor: { type: "system" } },
      limit,
    );
  }
  await insertMembership(tx, {
    id: newId("mem_", at),
    vendorId: principal.vendorId,
    userId,
    role: "viewer",
    createdAt: at,
  });
}

export async function createScimUser(deps: Deps, principal: ScimPrincipal, input: ScimUserInput) {
  const email = normalizedUserName(input.userName);
  const name = nameFromInput(input) ?? email.slice(0, email.lastIndexOf("@"));
  const isActive = input.active ?? true;
  const externalId = input.externalId ?? null;
  const scimUserId = await deps.db.transaction(async (tx) => {
    const scope = await lockScimScope(tx, deps, principal);
    if (!scope.isInDomains(email)) {
      throw scimInvalidValue("userName is not in a verified domain of the SSO connection of this token");
    }
    await assertScimLicensed({ ...deps, db: tx }, principal.vendorId);
    await lockEmail(tx, email);
    const now = deps.now();
    const id = newId("scimu_", now);
    await assertExternalIdFree(tx, principal.vendorId, externalId, id);
    const [user] = await tx.select().from(users).where(eq(users.email, email)).for("update");
    const [known] = user
      ? await tx
          .select({ id: scimUsers.id })
          .from(scimUsers)
          .where(and(eq(scimUsers.vendorId, principal.vendorId), eq(scimUsers.userId, user.id)))
      : [];
    if (known) {
      throw scimConflict("this person is already provisioned; find them with a filter", "uniqueness");
    }
    const [member] = user
      ? await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, user.id)))
          .for("update")
      : [];
    if (member?.role === "owner") {
      throw scimConflict("SCIM cannot manage the owner of the vendor", "mutability");
    }
    const userId =
      user?.id ?? (await insertSsoUser(tx, { email, name, connectionId: principal.ssoConnectionId, at: now }));
    if (user && !user.emailVerified) {
      await takeOverUnverifiedUser(tx, user.id, { name, connectionId: principal.ssoConnectionId, at: now });
    }
    if (user?.emailVerified && user.name !== name && (await ownsProfile(tx, user, principal))) {
      await tx.update(users).set({ name, updatedAt: now }).where(eq(users.id, user.id));
    }
    if (isActive && !member) {
      await admit(tx, deps, principal, userId, now);
    }
    await tx.insert(scimUsers).values({
      id,
      vendorId: principal.vendorId,
      userId,
      ssoConnectionId: principal.ssoConnectionId,
      externalId,
      displayName: name,
      createdAt: now,
      updatedAt: now,
    });
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "scim.user_provisioned",
        vendorId: principal.vendorId,
        at: now,
        data: {
          action: member ? "adopted" : "created",
          scimTokenId: principal.id,
          scimUserId: id,
          userId,
          email,
          active: isActive,
        },
      },
    );
    if (!isActive && member) {
      await offboard(tx, principal, await findUser(tx, principal.vendorId, id), now, "deactivated");
    }
    return id;
  });
  return getScimUser(deps, principal, scimUserId);
}

async function applyUserChanges(
  tx: Tx,
  deps: Deps,
  principal: ScimPrincipal,
  scope: ScimScope,
  current: Row,
  desired: DesiredUser,
) {
  if (desired.active) {
    await assertScimLicensed({ ...deps, db: tx }, principal.vendorId);
  }
  const [user] = await tx.select().from(users).where(eq(users.id, current.userId)).for("update");
  const target = await findUser(tx, principal.vendorId, current.id, true);
  if (!user) {
    throw new AppError("not_found", NOT_FOUND);
  }
  assertWritable(principal, target);
  const now = deps.now();
  if (!desired.active && target.role !== null) {
    await offboard(tx, principal, target, now, "deactivated");
  }
  if (!desired.active && !(await licensed(tx, deps, principal))) {
    return;
  }
  const isOwnProfile = await ownsProfile(tx, user, principal);
  if (desired.email !== user.email) {
    if (!isOwnProfile) {
      throw scimConflict(
        "the account of this person is not managed by this connection; they change their email themselves",
        "mutability",
      );
    }
    if (!scope.isInDomains(desired.email)) {
      throw scimInvalidValue("userName is not in a verified domain of the SSO connection of this token");
    }
    await lockEmail(tx, desired.email);
    const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, desired.email));
    if (taken) {
      throw scimConflict("this email cannot be used", "uniqueness");
    }
    await tx.update(users).set({ email: desired.email, updatedAt: now }).where(eq(users.id, user.id));
    await revokeUserSessions(tx, user.id);
  }
  if (isOwnProfile && desired.name !== user.name) {
    await tx.update(users).set({ name: desired.name, updatedAt: now }).where(eq(users.id, user.id));
  }
  if (desired.externalId !== target.externalId) {
    await assertExternalIdFree(tx, principal.vendorId, desired.externalId, target.id);
  }
  if (desired.externalId !== target.externalId || desired.name !== target.displayName || desired.email !== user.email) {
    await tx
      .update(scimUsers)
      .set({ externalId: desired.externalId, displayName: desired.name, updatedAt: now })
      .where(eq(scimUsers.id, target.id));
  }
  if (desired.active && target.role === null) {
    if (!scope.isInDomains(desired.email)) {
      throw scimInvalidValue("userName is not in a verified domain of the SSO connection of this token");
    }
    await admit(tx, deps, principal, user.id, now);
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "scim.user_provisioned",
        vendorId: principal.vendorId,
        at: now,
        data: {
          action: "reactivated",
          scimTokenId: principal.id,
          scimUserId: target.id,
          userId: user.id,
          email: desired.email,
          active: true,
        },
      },
    );
  }
}

async function licensed(tx: Tx, deps: Deps, principal: ScimPrincipal) {
  return assertScimLicensed({ ...deps, db: tx }, principal.vendorId).then(
    () => true,
    () => false,
  );
}

export async function replaceScimUser(deps: Deps, principal: ScimPrincipal, id: string, input: ScimUserInput) {
  const email = normalizedUserName(input.userName);
  await deps.db.transaction(async (tx) => {
    const scope = await lockScimScope(tx, deps, principal);
    const current = await findUser(tx, principal.vendorId, id);
    await applyUserChanges(tx, deps, principal, scope, current, {
      email,
      name: nameFromInput(input) ?? current.displayName,
      givenName: "",
      familyName: "",
      externalId: input.externalId === undefined ? current.externalId : input.externalId,
      active: input.active ?? current.role !== null,
    });
  });
  return getScimUser(deps, principal, id);
}

function setNamePart(desired: DesiredUser, part: "givenName" | "familyName", value: unknown) {
  desired[part] = typeof value === "string" ? value.trim() : "";
  const joined = [desired.givenName, desired.familyName].filter(Boolean).join(" ");
  desired.name = joined ? joined.slice(0, MAX_NAME_LENGTH) : desired.name;
}

function setFullName(desired: DesiredUser, value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return;
  }
  desired.name = value.trim().slice(0, MAX_NAME_LENGTH);
}

const PATCH_ATTRIBUTES: Record<string, (desired: DesiredUser, value: unknown) => void> = {
  username: (desired, value) => {
    desired.email = scimStringValue(value, "userName");
  },
  externalid: (desired, value) => {
    desired.externalId = value === undefined || value === null ? null : scimStringValue(value, "externalId");
  },
  active: (desired, value) => {
    const parsed = ScimBooleanSchema.safeParse(value);
    if (!parsed.success) {
      throw scimInvalidValue("active needs true or false");
    }
    desired.active = parsed.data;
  },
  displayname: setFullName,
  "name.formatted": setFullName,
  "name.givenname": (desired, value) => setNamePart(desired, "givenName", value),
  "name.familyname": (desired, value) => setNamePart(desired, "familyName", value),
  name: (desired, value) => {
    if (typeof value !== "object" || value === null) {
      return;
    }
    for (const [key, part] of Object.entries(value)) {
      attributeHandler(PATCH_ATTRIBUTES, `name.${key.toLowerCase()}`)?.(desired, part);
    }
  },
};

export async function patchScimUser(deps: Deps, principal: ScimPrincipal, id: string, patch: ScimPatch) {
  await deps.db.transaction(async (tx) => {
    const scope = await lockScimScope(tx, deps, principal);
    const current = await findUser(tx, principal.vendorId, id);
    const [givenName = "", ...familyName] = current.displayName.split(" ");
    const desired: DesiredUser = {
      email: current.email,
      name: current.displayName,
      givenName,
      familyName: familyName.join(" "),
      externalId: current.externalId,
      active: current.role !== null,
    };
    for (const operation of patch.Operations) {
      const isRemove = operation.op.toLowerCase() === "remove";
      const value = isRemove ? undefined : operation.value;
      if (!operation.path && (typeof value !== "object" || value === null)) {
        throw scimInvalidValue("an operation without a path needs an object value");
      }
      const entries = operation.path ? [[operation.path, value] as const] : Object.entries(value ?? {});
      for (const [path, attributeValue] of entries) {
        const attribute = path.toLowerCase().replace(CORE_USER_PREFIX, "");
        attributeHandler(PATCH_ATTRIBUTES, attribute)?.(desired, attributeValue);
      }
    }
    await applyUserChanges(tx, deps, principal, scope, current, {
      ...desired,
      email: normalizedUserName(desired.email),
    });
  });
  return getScimUser(deps, principal, id);
}

export async function deleteScimUser(deps: Deps, principal: ScimPrincipal, id: string) {
  await deps.db.transaction(async (tx) => {
    await lockScimScope(tx, deps, principal);
    const unlocked = await findUser(tx, principal.vendorId, id);
    await tx.select({ id: users.id }).from(users).where(eq(users.id, unlocked.userId)).for("update");
    const target = await findUser(tx, principal.vendorId, id, true);
    assertWritable(principal, target);
    const now = deps.now();
    await offboard(tx, principal, target, now, "removed");
    await tx.delete(scimUsers).where(eq(scimUsers.id, target.id));
  });
}
