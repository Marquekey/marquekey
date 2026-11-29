import { scimGroupMembers, scimGroups, scimUsers } from "@marquekey/db/enterprise/scim";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, count, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import type { BaseDeps, Deps, ScimPrincipal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { deleteGrantsOfSubject } from "../roles/roles.grants.ts";
import { groupHasVendorMapping, recomputeRoles } from "./scim.mappings.ts";
import {
  SCIM_GROUP_SCHEMA,
  SCIM_LIST_SCHEMA,
  type ScimGroupInput,
  ScimGroupMembersSchema,
  type ScimPatch,
} from "./scim.schemas.ts";
import {
  assertScimLicensed,
  attributeHandler,
  lockScimScope,
  parseScimFilter,
  scimBaseUrl,
  scimConflict,
  scimInvalidValue,
  scimPage,
  scimStringValue,
} from "./scim.service.ts";

const MAX_NAME_LENGTH = 100;
const CORE_GROUP_PREFIX = `${SCIM_GROUP_SCHEMA.toLowerCase()}:`;
const MEMBER_PATH = /^members\[\s*value\s+eq\s+"([^"]+)"\s*\]$/i;
const GROUP_NOT_FOUND = defineMessage("group not found");

interface GroupRow {
  id: string;
  displayName: string;
  externalId: string | null;
  createdAt: Date;
}

interface GroupMember {
  groupId: string;
  scimUserId: string;
  userId: string;
  email: string;
}

interface DesiredGroup {
  name: string;
  externalId: string | null;
  members: Set<string>;
}

const GROUP_COLUMNS = {
  id: scimGroups.id,
  displayName: scimGroups.displayName,
  externalId: scimGroups.externalId,
  createdAt: scimGroups.createdAt,
};

function ownGroups(principal: ScimPrincipal) {
  return and(eq(scimGroups.vendorId, principal.vendorId), eq(scimGroups.ssoConnectionId, principal.ssoConnectionId));
}

async function findGroup(db: BaseDeps["db"], principal: ScimPrincipal, id: string, lock = false): Promise<GroupRow> {
  const query = db
    .select(GROUP_COLUMNS)
    .from(scimGroups)
    .where(and(ownGroups(principal), eq(scimGroups.id, id)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) {
    throw new AppError("not_found", GROUP_NOT_FOUND);
  }
  return row;
}

async function findMembers(db: BaseDeps["db"], vendorId: string, groupIds: string[]): Promise<GroupMember[]> {
  if (groupIds.length === 0) {
    return [];
  }
  return db
    .select({
      groupId: scimGroupMembers.scimGroupId,
      scimUserId: scimUsers.id,
      userId: scimGroupMembers.userId,
      email: users.email,
    })
    .from(scimGroupMembers)
    .innerJoin(
      scimUsers,
      and(eq(scimUsers.vendorId, scimGroupMembers.vendorId), eq(scimUsers.userId, scimGroupMembers.userId)),
    )
    .innerJoin(users, eq(users.id, scimGroupMembers.userId))
    .where(and(eq(scimGroupMembers.vendorId, vendorId), inArray(scimGroupMembers.scimGroupId, groupIds)))
    .orderBy(asc(users.email));
}

function isMembersExcluded(excludedAttributes: string | undefined) {
  return (excludedAttributes ?? "")
    .split(",")
    .some((attribute) => attribute.trim().toLowerCase().replace(CORE_GROUP_PREFIX, "") === "members");
}

function toScimGroup(publicUrl: string, group: GroupRow, members: GroupMember[] | null) {
  const base = scimBaseUrl(publicUrl);
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: group.id,
    ...(group.externalId ? { externalId: group.externalId } : {}),
    displayName: group.displayName,
    ...(members
      ? {
          members: members.map((member) => ({
            value: member.scimUserId,
            display: member.email,
            $ref: `${base}/Users/${member.scimUserId}`,
          })),
        }
      : {}),
    meta: { resourceType: "Group", created: group.createdAt.toISOString(), location: `${base}/Groups/${group.id}` },
  };
}

async function assertGroupIdentityFree(tx: Tx, principal: ScimPrincipal, groupId: string, desired: DesiredGroup) {
  const [sameName] = await tx
    .select({ id: scimGroups.id })
    .from(scimGroups)
    .where(
      and(
        ownGroups(principal),
        sql`lower(${scimGroups.displayName}) = lower(${desired.name})`,
        ne(scimGroups.id, groupId),
      ),
    );
  if (sameName) {
    throw scimConflict(`another group of this connection is named ${desired.name}`, "uniqueness");
  }
  if (desired.externalId) {
    const [sameExternal] = await tx
      .select({ id: scimGroups.id })
      .from(scimGroups)
      .where(and(ownGroups(principal), eq(scimGroups.externalId, desired.externalId), ne(scimGroups.id, groupId)));
    if (sameExternal) {
      throw scimConflict("another group of this connection has this externalId", "uniqueness");
    }
  }
}

async function syncMembers(
  tx: Tx,
  deps: Deps,
  principal: ScimPrincipal,
  group: { id: string },
  current: GroupMember[],
  desired: Set<string>,
) {
  const currentIds = new Set(current.map((member) => member.scimUserId));
  const toAdd = [...desired].filter((scimUserId) => !currentIds.has(scimUserId));
  const removed = current.filter((member) => !desired.has(member.scimUserId));
  const found =
    toAdd.length === 0
      ? []
      : await tx
          .select({ id: scimUsers.id, userId: scimUsers.userId })
          .from(scimUsers)
          .innerJoin(
            memberships,
            and(eq(memberships.vendorId, scimUsers.vendorId), eq(memberships.userId, scimUsers.userId)),
          )
          .where(
            and(
              eq(scimUsers.vendorId, principal.vendorId),
              eq(scimUsers.ssoConnectionId, principal.ssoConnectionId),
              inArray(scimUsers.id, toAdd),
            ),
          )
          .for("key share", { of: memberships });
  const unknown = toAdd.filter((scimUserId) => !found.some((user) => user.id === scimUserId));
  if (unknown.length > 0) {
    throw scimInvalidValue(`members are not active users of this connection: ${unknown.join(", ")}`);
  }
  if (removed.length > 0) {
    await tx.delete(scimGroupMembers).where(
      and(
        eq(scimGroupMembers.vendorId, principal.vendorId),
        eq(scimGroupMembers.scimGroupId, group.id),
        inArray(
          scimGroupMembers.userId,
          removed.map((member) => member.userId),
        ),
      ),
    );
  }
  if (found.length > 0) {
    await tx
      .insert(scimGroupMembers)
      .values(found.map((user) => ({ vendorId: principal.vendorId, scimGroupId: group.id, userId: user.userId })))
      .onConflictDoNothing();
  }
  const addedUserIds = found.map((user) => user.userId);
  const removedUserIds = removed.map((member) => member.userId);
  if (
    addedUserIds.length + removedUserIds.length > 0 &&
    (await groupHasVendorMapping(tx, principal.vendorId, group.id))
  ) {
    await recomputeRoles(tx, principal.vendorId, [...addedUserIds, ...removedUserIds], deps.now());
  }
  return { addedUserIds, removedUserIds };
}

export async function listScimGroups(
  deps: Deps,
  principal: ScimPrincipal,
  query: {
    filter?: string | undefined;
    startIndex?: number | undefined;
    count?: number | undefined;
    excludedAttributes?: string | undefined;
  },
) {
  const { startIndex, pageSize } = scimPage(query);
  let match: SQL | undefined;
  if (query.filter !== undefined) {
    const { attribute, value } = parseScimFilter(query.filter);
    if (attribute === "displayname") {
      match = sql`lower(${scimGroups.displayName}) = lower(${value})`;
    } else if (attribute === "externalid") {
      match = eq(scimGroups.externalId, value);
    } else {
      throw new AppError(
        "invalid_request",
        defineMessage('filter supports displayName eq "..." and externalId eq "..."'),
        {},
        { scimType: "invalidFilter" },
      );
    }
  }
  const where = and(ownGroups(principal), match);
  const [total] = await deps.db.select({ total: count() }).from(scimGroups).where(where);
  const rows =
    pageSize === 0
      ? []
      : await deps.db
          .select(GROUP_COLUMNS)
          .from(scimGroups)
          .where(where)
          .orderBy(asc(scimGroups.createdAt), asc(scimGroups.id))
          .offset(startIndex - 1)
          .limit(pageSize);
  const members = isMembersExcluded(query.excludedAttributes)
    ? null
    : await findMembers(
        deps.db,
        principal.vendorId,
        rows.map((row) => row.id),
      );
  return {
    schemas: [SCIM_LIST_SCHEMA],
    totalResults: total?.total ?? 0,
    startIndex,
    itemsPerPage: rows.length,
    Resources: rows.map((row) =>
      toScimGroup(
        deps.config.MARQUEKEY_PUBLIC_URL,
        row,
        members?.filter((member) => member.groupId === row.id) ?? null,
      ),
    ),
  };
}

export async function getScimGroup(
  deps: Deps,
  principal: ScimPrincipal,
  id: string,
  query: { excludedAttributes?: string | undefined } = {},
) {
  const group = await findGroup(deps.db, principal, id);
  const members = isMembersExcluded(query.excludedAttributes)
    ? null
    : await findMembers(deps.db, principal.vendorId, [group.id]);
  return toScimGroup(deps.config.MARQUEKEY_PUBLIC_URL, group, members);
}

export async function createScimGroup(deps: Deps, principal: ScimPrincipal, input: ScimGroupInput) {
  const desired: DesiredGroup = {
    name: input.displayName,
    externalId: input.externalId ?? null,
    members: new Set(input.members?.map((member) => member.value)),
  };
  const groupId = await deps.db.transaction(async (tx) => {
    await lockScimScope(tx, deps, principal);
    await assertScimLicensed({ ...deps, db: tx }, principal.vendorId);
    const now = deps.now();
    await assertGroupIdentityFree(tx, principal, "", desired);
    const id = newId("scimg_", now);
    await tx.insert(scimGroups).values({
      id,
      vendorId: principal.vendorId,
      ssoConnectionId: principal.ssoConnectionId,
      displayName: desired.name,
      externalId: desired.externalId,
      createdAt: now,
      updatedAt: now,
    });
    const { addedUserIds } = await syncMembers(tx, deps, principal, { id }, [], desired.members);
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "scim.group_synced",
        vendorId: principal.vendorId,
        at: now,
        data: {
          action: "created",
          scimTokenId: principal.id,
          scimGroupId: id,
          name: desired.name,
          externalId: desired.externalId,
          addedUserIds,
        },
      },
    );
    return id;
  });
  return getScimGroup(deps, principal, groupId);
}

async function updateGroup(
  deps: Deps,
  principal: ScimPrincipal,
  id: string,
  change: (group: GroupRow, desired: DesiredGroup) => void,
) {
  await deps.db.transaction(async (tx) => {
    await lockScimScope(tx, deps, principal);
    const group = await findGroup(tx, principal, id, true);
    const current = await findMembers(tx, principal.vendorId, [group.id]);
    const desired: DesiredGroup = {
      name: group.displayName,
      externalId: group.externalId,
      members: new Set(current.map((member) => member.scimUserId)),
    };
    change(group, desired);
    if (desired.name.length > MAX_NAME_LENGTH) {
      throw scimInvalidValue(`displayName has at most ${MAX_NAME_LENGTH} characters`);
    }
    const currentIds = new Set(current.map((member) => member.scimUserId));
    const isRenamed = desired.name !== group.displayName;
    const isRetagged = desired.externalId !== group.externalId;
    const isGrowing = [...desired.members].some((scimUserId) => !currentIds.has(scimUserId));
    if (isRenamed || isRetagged || isGrowing) {
      await assertScimLicensed({ ...deps, db: tx }, principal.vendorId);
    }
    await assertGroupIdentityFree(tx, principal, group.id, desired);
    const now = deps.now();
    if (isRenamed || isRetagged) {
      await tx
        .update(scimGroups)
        .set({ displayName: desired.name, externalId: desired.externalId, updatedAt: now })
        .where(eq(scimGroups.id, group.id));
    }
    const { addedUserIds, removedUserIds } = await syncMembers(tx, deps, principal, group, current, desired.members);
    if (!isRenamed && !isRetagged && addedUserIds.length + removedUserIds.length === 0) {
      return;
    }
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "scim.group_synced",
        vendorId: principal.vendorId,
        at: now,
        data: {
          action: "updated",
          scimTokenId: principal.id,
          scimGroupId: group.id,
          name: desired.name,
          previousName: isRenamed ? group.displayName : null,
          externalId: desired.externalId,
          addedUserIds,
          removedUserIds,
        },
      },
    );
  });
  return getScimGroup(deps, principal, id);
}

export function replaceScimGroup(deps: Deps, principal: ScimPrincipal, id: string, input: ScimGroupInput) {
  return updateGroup(deps, principal, id, (_group, desired) => {
    desired.name = input.displayName;
    desired.externalId = input.externalId === undefined ? desired.externalId : input.externalId;
    if (input.members) {
      desired.members = new Set(input.members.map((member) => member.value));
    }
  });
}

const GROUP_ATTRIBUTES: Record<string, (desired: DesiredGroup, op: string, value: unknown) => void> = {
  displayname: (desired, op, value) => {
    if (op === "remove") {
      throw scimInvalidValue("displayName cannot be removed");
    }
    desired.name = scimStringValue(value, "displayName");
  },
  externalid: (desired, op, value) => {
    desired.externalId = op === "remove" || value === null ? null : scimStringValue(value, "externalId");
  },
  members: (desired, op, value) => {
    if (op === "remove" && value === undefined) {
      desired.members.clear();
      return;
    }
    const parsed = ScimGroupMembersSchema.safeParse(value);
    if (!parsed.success) {
      throw scimInvalidValue("members needs a list of { value } with the ids of users of this vendor");
    }
    if (op === "replace") {
      desired.members.clear();
    }
    for (const member of parsed.data) {
      if (op === "remove") {
        desired.members.delete(member.value);
        continue;
      }
      desired.members.add(member.value);
    }
  },
};

export function patchScimGroup(deps: Deps, principal: ScimPrincipal, id: string, patch: ScimPatch) {
  return updateGroup(deps, principal, id, (_group, desired) => {
    for (const operation of patch.Operations) {
      const op = operation.op.toLowerCase();
      const path = operation.path?.trim() ?? "";
      const memberPath = path.match(MEMBER_PATH);
      if (memberPath && op === "remove") {
        desired.members.delete(memberPath[1] ?? "");
        continue;
      }
      if (!path && (typeof operation.value !== "object" || operation.value === null)) {
        throw scimInvalidValue("an operation without a path needs an object value");
      }
      const entries = path ? [[path, operation.value] as const] : Object.entries(operation.value ?? {});
      for (const [attributePath, value] of entries) {
        attributeHandler(GROUP_ATTRIBUTES, attributePath.toLowerCase().replace(CORE_GROUP_PREFIX, ""))?.(
          desired,
          op,
          value,
        );
      }
    }
  });
}

export async function deleteScimGroup(deps: Deps, principal: ScimPrincipal, id: string) {
  await deps.db.transaction(async (tx) => {
    await lockScimScope(tx, deps, principal);
    const group = await findGroup(tx, principal, id, true);
    const members = await tx
      .select({ userId: scimGroupMembers.userId })
      .from(scimGroupMembers)
      .where(and(eq(scimGroupMembers.vendorId, principal.vendorId), eq(scimGroupMembers.scimGroupId, group.id)));
    const hadVendorMapping = await groupHasVendorMapping(tx, principal.vendorId, group.id);
    await deleteGrantsOfSubject(tx, { vendorId: principal.vendorId, subjectKind: "scim_group", subjectId: group.id });
    await tx.delete(scimGroups).where(and(eq(scimGroups.vendorId, principal.vendorId), eq(scimGroups.id, group.id)));
    const now = deps.now();
    if (hadVendorMapping) {
      await recomputeRoles(
        tx,
        principal.vendorId,
        members.map((member) => member.userId),
        now,
      );
    }
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "scim.group_synced",
        vendorId: principal.vendorId,
        at: now,
        data: {
          action: "deleted",
          scimTokenId: principal.id,
          scimGroupId: group.id,
          name: group.displayName,
          externalId: group.externalId,
        },
      },
    );
  });
}
