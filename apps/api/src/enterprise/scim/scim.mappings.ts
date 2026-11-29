import { type GrantRole, productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { scimGroupMappings, scimGroupMembers, scimGroups } from "@marquekey/db/enterprise/scim";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { memberships } from "@marquekey/db/members";
import { products } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { and, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import type { BaseDeps, Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { revokeInvitationsAboveRole } from "../../invitations/invitations.service.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";

const GROUPS_ORDER: Keyset = { sort: scimGroups.createdAt, id: scimGroups.id, direction: "asc" };

const RANK: Readonly<Record<GrantRole, number>> = { admin: 5, developer: 4, sales: 3, support: 2, viewer: 1 };

const GROUP_NOT_FOUND = defineMessage("group not found");
const MAPPING_NOT_FOUND = defineMessage("mapping not found");

export function widestRole(roles: readonly GrantRole[]): GrantRole | null {
  return roles.reduce<GrantRole | null>((best, role) => (best === null || RANK[role] > RANK[best] ? role : best), null);
}

export async function recomputeRoles(tx: Tx, vendorId: string, userIds: readonly string[], at: Date) {
  for (const userId of new Set(userIds)) {
    const [member] = await tx
      .select({ id: memberships.id, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, userId)))
      .for("update");
    if (!member || member.role === "owner") {
      continue;
    }
    const mapped = await tx
      .select({ role: scimGroupMappings.role })
      .from(scimGroupMembers)
      .innerJoin(
        scimGroupMappings,
        and(
          eq(scimGroupMappings.vendorId, scimGroupMembers.vendorId),
          eq(scimGroupMappings.scimGroupId, scimGroupMembers.scimGroupId),
        ),
      )
      .where(
        and(
          eq(scimGroupMembers.vendorId, vendorId),
          eq(scimGroupMembers.userId, userId),
          isNull(scimGroupMappings.productIds),
          isNotNull(scimGroupMappings.role),
        ),
      );
    const role: Role = widestRole(mapped.flatMap((row) => (row.role ? [row.role] : []))) ?? "viewer";
    if (role === member.role) {
      continue;
    }
    await tx.update(memberships).set({ role }).where(eq(memberships.id, member.id));
    const invitations = await revokeInvitationsAboveRole(tx, vendorId, userId, role, at);
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "user.role_changed",
        vendorId,
        at,
        data: { userId, from: member.role, to: role, invitations, source: "scim" },
      },
    );
  }
}

export async function groupHasVendorMapping(tx: Tx, vendorId: string, groupId: string) {
  const [row] = await tx
    .select({ id: scimGroupMappings.id })
    .from(scimGroupMappings)
    .where(
      and(
        eq(scimGroupMappings.vendorId, vendorId),
        eq(scimGroupMappings.scimGroupId, groupId),
        isNull(scimGroupMappings.productIds),
      ),
    );
  return row !== undefined;
}

function mappingView(row: typeof scimGroupMappings.$inferSelect, roleName: string | null) {
  return {
    id: row.id,
    scimGroupId: row.scimGroupId,
    role: row.role,
    customRoleId: row.customRoleId,
    customRoleName: roleName,
    productIds: row.productIds,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listScimGroupsForVendor(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "scimg_");
  const rows = await deps.db
    .select({ group: scimGroups, connectionName: ssoConnections.name })
    .from(scimGroups)
    .innerJoin(
      ssoConnections,
      and(eq(ssoConnections.vendorId, scimGroups.vendorId), eq(ssoConnections.id, scimGroups.ssoConnectionId)),
    )
    .where(and(eq(scimGroups.vendorId, principal.vendorId), afterPosition(window, GROUPS_ORDER)))
    .orderBy(...orderOf(GROUPS_ORDER))
    .limit(window.limit + 1);
  const ids = rows.slice(0, window.limit).map((row) => row.group.id);
  const counts =
    ids.length === 0
      ? []
      : await deps.db
          .select({ groupId: scimGroupMembers.scimGroupId, total: count() })
          .from(scimGroupMembers)
          .where(and(eq(scimGroupMembers.vendorId, principal.vendorId), inArray(scimGroupMembers.scimGroupId, ids)))
          .groupBy(scimGroupMembers.scimGroupId);
  const mappings =
    ids.length === 0
      ? []
      : await deps.db
          .select({ mapping: scimGroupMappings, roleName: roleDefinitions.name })
          .from(scimGroupMappings)
          .leftJoin(
            roleDefinitions,
            and(
              eq(roleDefinitions.vendorId, scimGroupMappings.vendorId),
              eq(roleDefinitions.id, scimGroupMappings.customRoleId),
            ),
          )
          .where(and(eq(scimGroupMappings.vendorId, principal.vendorId), inArray(scimGroupMappings.scimGroupId, ids)))
          .orderBy(scimGroupMappings.createdAt, scimGroupMappings.id);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.group.createdAt, id: row.group.id }),
    (row) => ({
      id: row.group.id,
      displayName: row.group.displayName,
      externalId: row.group.externalId,
      connection: { id: row.group.ssoConnectionId, name: row.connectionName },
      memberCount: counts.find((entry) => entry.groupId === row.group.id)?.total ?? 0,
      mappings: mappings
        .filter((entry) => entry.mapping.scimGroupId === row.group.id)
        .map((entry) => mappingView(entry.mapping, entry.roleName)),
      createdAt: row.group.createdAt.toISOString(),
    }),
  );
}

export interface MappingInput {
  role?: GrantRole | undefined;
  customRoleId?: string | undefined;
  productIds?: string[] | undefined;
}

function normalizedMapping(input: MappingInput) {
  const productIds = input.productIds === undefined ? null : [...new Set(input.productIds)];
  if ((input.role === undefined) === (input.customRoleId === undefined)) {
    throw new AppError("invalid_request", defineMessage("send exactly one of role and customRoleId"));
  }
  if (input.customRoleId !== undefined && productIds === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("customRoleId: a custom role needs productIds"),
      {},
      { setting: "customRoleId" },
    );
  }
  if (productIds !== null && productIds.length === 0) {
    throw new AppError(
      "invalid_request",
      defineMessage("productIds: send at least one product, or none for a role of the vendor"),
      {},
      { setting: "productIds" },
    );
  }
  return productIds;
}

async function customRoleName(tx: Tx, vendorId: string, customRoleId: string | undefined) {
  if (customRoleId === undefined) {
    return null;
  }
  const [role] = await tx
    .select({ name: roleDefinitions.name, archivedAt: roleDefinitions.archivedAt })
    .from(roleDefinitions)
    .where(and(eq(roleDefinitions.vendorId, vendorId), eq(roleDefinitions.id, customRoleId)));
  if (!role || role.archivedAt !== null) {
    throw new AppError("not_found", defineMessage("role not found"));
  }
  return role.name;
}

async function assertProductsOwned(tx: Tx, vendorId: string, productIds: string[]) {
  const owned = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.vendorId, vendorId), inArray(products.id, productIds)));
  if (owned.length !== productIds.length) {
    throw new AppError("not_found", defineMessage("product not found"));
  }
}

export async function createMapping(deps: Deps, principal: Principal, groupId: string, input: MappingInput) {
  await assertOwnerProof(deps, principal);
  const productIds = normalizedMapping(input);
  const now = deps.now();
  const id = newId("scimm_", now);
  const created = await deps.db
    .transaction(async (tx) => {
      const licensed = { ...deps, db: tx };
      await assertCapabilityEnabled(licensed, "auth.sso", principal.vendorId);
      if (productIds !== null) {
        await assertCapabilityEnabled(licensed, "auth.productRoles", principal.vendorId);
      }
      const [group] = await tx
        .select({ id: scimGroups.id })
        .from(scimGroups)
        .where(and(eq(scimGroups.vendorId, principal.vendorId), eq(scimGroups.id, groupId)))
        .for("update");
      if (!group) {
        throw new AppError("not_found", GROUP_NOT_FOUND);
      }
      const roleName = await customRoleName(tx, principal.vendorId, input.customRoleId);
      if (productIds !== null) {
        await assertProductsOwned(tx, principal.vendorId, productIds);
      } else if (await groupHasVendorMapping(tx, principal.vendorId, groupId)) {
        throw new AppError(
          "scim_mapping_exists",
          defineMessage("this group already has a mapping of a role of the vendor"),
        );
      }
      const [row] = await tx
        .insert(scimGroupMappings)
        .values({
          id,
          vendorId: principal.vendorId,
          scimGroupId: groupId,
          role: input.role ?? null,
          customRoleId: input.customRoleId ?? null,
          productIds,
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the mapping was not created");
      }
      for (const productId of productIds ?? []) {
        await tx.insert(productRoleGrants).values({
          id: newId("prg_", now),
          vendorId: principal.vendorId,
          productId,
          subjectKind: "scim_group",
          subjectId: groupId,
          role: input.role ?? null,
          customRoleId: input.customRoleId ?? null,
          createdBy: id,
          createdAt: now,
        });
      }
      if (productIds === null) {
        const members = await tx
          .select({ userId: scimGroupMembers.userId })
          .from(scimGroupMembers)
          .where(and(eq(scimGroupMembers.vendorId, principal.vendorId), eq(scimGroupMembers.scimGroupId, groupId)));
        await recomputeRoles(
          tx,
          principal.vendorId,
          members.map((member) => member.userId),
          now,
        );
      }
      await recordForPrincipal(tx, principal, {
        action: "scim.mapping_created",
        vendorId: principal.vendorId,
        at: now,
        data: { mappingId: id, scimGroupId: groupId, role: row.role, customRoleId: row.customRoleId, productIds },
      });
      return mappingView(row, roleName);
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "grant_exists",
          defineMessage("this group already has a grant on one of these products"),
          {},
          { setting: "productIds" },
        );
      }
      throw error;
    });
  return created;
}

export async function deleteMapping(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [mapping] = await tx
      .delete(scimGroupMappings)
      .where(and(eq(scimGroupMappings.vendorId, principal.vendorId), eq(scimGroupMappings.id, id)))
      .returning();
    if (!mapping) {
      throw new AppError("not_found", MAPPING_NOT_FOUND);
    }
    await tx
      .delete(productRoleGrants)
      .where(
        and(
          eq(productRoleGrants.vendorId, principal.vendorId),
          eq(productRoleGrants.subjectKind, "scim_group"),
          eq(productRoleGrants.subjectId, mapping.scimGroupId),
          eq(productRoleGrants.createdBy, mapping.id),
        ),
      );
    if (mapping.productIds === null) {
      const members = await tx
        .select({ userId: scimGroupMembers.userId })
        .from(scimGroupMembers)
        .where(
          and(eq(scimGroupMembers.vendorId, principal.vendorId), eq(scimGroupMembers.scimGroupId, mapping.scimGroupId)),
        );
      await recomputeRoles(
        tx,
        principal.vendorId,
        members.map((member) => member.userId),
        now,
      );
    }
    await recordForPrincipal(tx, principal, {
      action: "scim.mapping_deleted",
      vendorId: principal.vendorId,
      at: now,
      data: { mappingId: id, scimGroupId: mapping.scimGroupId, productIds: mapping.productIds },
    });
  });
  return { status: true as const };
}
