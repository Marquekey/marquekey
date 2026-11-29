import { apiKeys } from "@marquekey/db/api-keys";
import {
  type GrantRole,
  type GrantSubjectKind,
  productRoleGrants,
  roleDefinitions,
} from "@marquekey/db/enterprise/roles";
import { scimGroupMembers, scimGroups } from "@marquekey/db/enterprise/scim";
import { memberships } from "@marquekey/db/members";
import { products } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { AccessLevel } from "@marquekey/platform/roles";
import { and, count, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { SCOPE_PERMISSIONS, type Scope } from "../../api-keys/api-keys.catalog.ts";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import type { Deps, GrantLevels, Principal, Tx } from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedProduct } from "../../infra/products.ts";
import { archivedFilter } from "../../infra/scope.ts";
import { vendorSetting } from "../../infra/settings.ts";
import {
  customLevels,
  effectiveLevel,
  GRANT_PRESETS,
  isLevelWithin,
  levelOf,
  mergeLevels,
  PRODUCT_PERMISSIONS,
  type ProductPermission,
  presetLevels,
  storedPermissions,
} from "../../permissions/permissions.service.ts";
import { levelsOfGrant } from "./roles.grants.ts";

const ROLES_ORDER: Keyset = { sort: roleDefinitions.createdAt, id: roleDefinitions.id, direction: "asc" };
const GRANTS_ORDER: Keyset = { sort: productRoleGrants.createdAt, id: productRoleGrants.id, direction: "asc" };
const ROLE_NOT_FOUND = defineMessage("role not found");
const GRANT_NOT_FOUND = defineMessage("grant not found");

type RoleRow = typeof roleDefinitions.$inferSelect;
type GrantRow = typeof productRoleGrants.$inferSelect;
export type PermissionLevels = Partial<Record<ProductPermission, AccessLevel>>;

function levelsView(levels: GrantLevels): Record<ProductPermission, AccessLevel> {
  return Object.fromEntries(
    PRODUCT_PERMISSIONS.map((permission) => [permission, levelOf(levels, permission)]),
  ) as Record<ProductPermission, AccessLevel>;
}

function roleView(row: RoleRow, grantCount: number) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    permissions: levelsView(customLevels(row.permissions, false)),
    grantCount,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

function grantView(row: GrantRow, roleName: string | null) {
  return {
    id: row.id,
    productId: row.productId,
    subjectKind: row.subjectKind,
    subjectId: row.subjectId,
    role: row.role,
    customRoleId: row.customRoleId,
    customRoleName: roleName,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

async function grantCounts(db: Deps["db"] | Tx, vendorId: string, roleIds: readonly string[]) {
  if (roleIds.length === 0) {
    return new Map<string, number>();
  }
  const rows = await db
    .select({ roleId: productRoleGrants.customRoleId, total: count() })
    .from(productRoleGrants)
    .where(and(eq(productRoleGrants.vendorId, vendorId), inArray(productRoleGrants.customRoleId, [...roleIds])))
    .groupBy(productRoleGrants.customRoleId);
  return new Map(rows.map((row) => [row.roleId ?? "", row.total]));
}

function wider(principal: Principal, levels: GrantLevels, productId: string | null): ProductPermission[] {
  return PRODUCT_PERMISSIONS.filter(
    (permission) => !isLevelWithin(levelOf(levels, permission), effectiveLevel(principal, permission, productId)),
  );
}

function assertWithinCreator(principal: Principal, levels: GrantLevels, productId: string | null) {
  const missing = wider(principal, levels, productId);
  if (missing.length > 0) {
    throw new AppError(
      "grant_wider_than_creator",
      defineMessage("you cannot give permissions you do not have: {permissions}"),
      { permissions: missing.join(", ") },
      { permissions: missing },
    );
  }
}

function widenedLevels(from: GrantLevels, to: GrantLevels): GrantLevels {
  return Object.fromEntries(
    PRODUCT_PERMISSIONS.map((permission) => {
      const level = levelOf(to, permission);
      return [permission, isLevelWithin(level, levelOf(from, permission)) ? "none" : level];
    }),
  );
}

function narrowestLevels(a: GrantLevels, b: GrantLevels): GrantLevels {
  return Object.fromEntries(
    PRODUCT_PERMISSIONS.map((permission) => {
      const left = levelOf(a, permission);
      const right = levelOf(b, permission);
      return [permission, isLevelWithin(left, right) ? left : right];
    }),
  );
}

function levelsOfScopes(scopes: readonly string[]): GrantLevels {
  const levels: Record<string, AccessLevel> = {};
  for (const scope of scopes) {
    const rule = SCOPE_PERMISSIONS[scope as Scope];
    if (!rule) {
      continue;
    }
    const level: AccessLevel = rule.access === "write" ? "full" : "read";
    const known = levels[rule.permission] ?? "none";
    levels[rule.permission] = isLevelWithin(level, known) ? known : level;
  }
  return levels;
}

async function memberLevelsAfter(tx: Tx, vendorId: string, userId: string, productId: string, removedId: string) {
  const [member] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.vendorId, vendorId), eq(memberships.userId, userId)));
  if (!member) {
    return null;
  }
  if (member.role === "owner") {
    return { isOwner: true, levels: presetLevels("owner") };
  }
  const groups = tx
    .select({ id: scimGroupMembers.scimGroupId })
    .from(scimGroupMembers)
    .where(and(eq(scimGroupMembers.vendorId, vendorId), eq(scimGroupMembers.userId, userId)));
  const rows = await tx
    .select({
      role: productRoleGrants.role,
      permissions: roleDefinitions.permissions,
      archivedAt: roleDefinitions.archivedAt,
    })
    .from(productRoleGrants)
    .leftJoin(
      roleDefinitions,
      and(
        eq(roleDefinitions.vendorId, productRoleGrants.vendorId),
        eq(roleDefinitions.id, productRoleGrants.customRoleId),
      ),
    )
    .where(
      and(
        eq(productRoleGrants.vendorId, vendorId),
        eq(productRoleGrants.productId, productId),
        ne(productRoleGrants.id, removedId),
        or(
          and(eq(productRoleGrants.subjectKind, "user"), eq(productRoleGrants.subjectId, userId)),
          and(eq(productRoleGrants.subjectKind, "scim_group"), inArray(productRoleGrants.subjectId, groups)),
        ),
      ),
    );
  const levels = rows
    .map(levelsOfGrant)
    .reduce<GrantLevels | null>((merged, next) => (merged ? mergeLevels(merged, next) : next), null);
  return { isOwner: false, levels: levels ?? presetLevels(member.role) };
}

async function assertKeyStaysWithin(tx: Tx, principal: Principal, row: GrantRow) {
  const [remaining] = await tx
    .select({ total: count() })
    .from(productRoleGrants)
    .where(
      and(
        eq(productRoleGrants.vendorId, row.vendorId),
        eq(productRoleGrants.subjectKind, "api_key"),
        eq(productRoleGrants.subjectId, row.subjectId),
        ne(productRoleGrants.id, row.id),
      ),
    );
  if ((remaining?.total ?? 0) > 0) {
    return;
  }
  const [key] = await tx
    .select({ createdBy: apiKeys.createdBy, scopes: apiKeys.scopes, productIds: apiKeys.productIds })
    .from(apiKeys)
    .where(and(eq(apiKeys.vendorId, row.vendorId), eq(apiKeys.id, row.subjectId)));
  if (!key?.createdBy) {
    return;
  }
  const productIds =
    key.productIds ??
    (await tx.select({ id: products.id }).from(products).where(eq(products.vendorId, row.vendorId))).map(
      (product) => product.id,
    );
  const scoped = levelsOfScopes(key.scopes);
  for (const productId of productIds) {
    const creator = await memberLevelsAfter(tx, row.vendorId, key.createdBy, productId, row.id);
    if (creator) {
      assertWithinCreator(principal, narrowestLevels(creator.levels, scoped), productId);
    }
  }
}

async function assertRemovalWithinCreator(tx: Tx, principal: Principal, row: GrantRow) {
  if (row.subjectKind === "api_key") {
    await assertKeyStaysWithin(tx, principal, row);
    return;
  }
  const userIds =
    row.subjectKind === "user"
      ? [row.subjectId]
      : (
          await tx
            .select({ userId: scimGroupMembers.userId })
            .from(scimGroupMembers)
            .where(and(eq(scimGroupMembers.vendorId, row.vendorId), eq(scimGroupMembers.scimGroupId, row.subjectId)))
        ).map((member) => member.userId);
  for (const userId of userIds) {
    const after = await memberLevelsAfter(tx, row.vendorId, userId, row.productId, row.id);
    if (after && !after.isOwner) {
      assertWithinCreator(principal, after.levels, row.productId);
    }
  }
}

async function assertRoleEditWithinCreator(tx: Tx, principal: Principal, current: RoleRow, levels: GrantLevels) {
  const widened = widenedLevels(customLevels(current.permissions, false), levels);
  const granted = await tx
    .selectDistinct({ productId: productRoleGrants.productId })
    .from(productRoleGrants)
    .where(and(eq(productRoleGrants.vendorId, principal.vendorId), eq(productRoleGrants.customRoleId, current.id)));
  for (const { productId } of granted) {
    assertWithinCreator(principal, widened, productId);
  }
}

function levelsOfInput(input: PermissionLevels): GrantLevels {
  const stored = storedPermissions(input);
  if (stored.length === 0) {
    throw new AppError(
      "invalid_request",
      defineMessage("permissions: choose at least one permission"),
      {},
      { setting: "permissions" },
    );
  }
  return customLevels(stored, false);
}

export async function listRoles(
  deps: Pick<Deps, "db">,
  principal: Principal,
  request: PageRequest & { archived?: "include" | "only" | undefined },
) {
  const window = await pageWindow(deps.db, request, "crl_");
  const rows = await deps.db
    .select()
    .from(roleDefinitions)
    .where(
      and(
        eq(roleDefinitions.vendorId, principal.vendorId),
        archivedFilter(roleDefinitions.archivedAt, request.archived),
        afterPosition(window, ROLES_ORDER),
      ),
    )
    .orderBy(...orderOf(ROLES_ORDER))
    .limit(window.limit + 1);
  const counts = await grantCounts(
    deps.db,
    principal.vendorId,
    rows.map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => roleView(row, counts.get(row.id) ?? 0),
  );
}

async function findRole(db: Deps["db"] | Tx, principal: Principal, id: string, lock = false) {
  const query = db
    .select()
    .from(roleDefinitions)
    .where(and(eq(roleDefinitions.vendorId, principal.vendorId), eq(roleDefinitions.id, id)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) {
    throw new AppError("not_found", ROLE_NOT_FOUND);
  }
  return row;
}

export async function getRole(deps: Pick<Deps, "db">, principal: Principal, id: string) {
  const row = await findRole(deps.db, principal, id);
  const counts = await grantCounts(deps.db, principal.vendorId, [row.id]);
  return roleView(row, counts.get(row.id) ?? 0);
}

function roleExists(name: string) {
  return new AppError(
    "role_exists",
    defineMessage("a role named {name} already exists"),
    { name },
    { setting: "name" },
  );
}

async function assertNameFree(tx: Tx, principal: Principal, name: string, except: string | null) {
  const [taken] = await tx
    .select({ id: roleDefinitions.id })
    .from(roleDefinitions)
    .where(
      and(
        eq(roleDefinitions.vendorId, principal.vendorId),
        except === null ? undefined : ne(roleDefinitions.id, except),
        sql`lower(${roleDefinitions.name}) = lower(${name})`,
      ),
    );
  if (taken) {
    throw roleExists(name);
  }
}

export async function createRole(
  deps: Deps,
  principal: Principal,
  input: { name: string; description?: string | null | undefined; permissions: PermissionLevels },
) {
  const levels = levelsOfInput(input.permissions);
  assertWithinCreator(principal, levels, null);
  const now = deps.now();
  const row = await deps.db
    .transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`roles:${principal.vendorId}`}))`);
      const limit = await vendorSetting(tx, principal.vendorId, "roles.maxPerVendor");
      const [counted] = await tx
        .select({ total: count() })
        .from(roleDefinitions)
        .where(and(eq(roleDefinitions.vendorId, principal.vendorId), isNull(roleDefinitions.archivedAt)));
      if ((counted?.total ?? 0) >= limit) {
        throw new AppError("role_limit_reached", defineMessage("this vendor already has {limit} custom roles"), {
          limit,
        });
      }
      await assertNameFree(tx, principal, input.name, null);
      const [created] = await tx
        .insert(roleDefinitions)
        .values({
          id: newId("crl_", now),
          vendorId: principal.vendorId,
          name: input.name,
          description: input.description ?? null,
          permissions: storedPermissions(levels),
          createdAt: now,
        })
        .returning();
      if (!created) {
        throw new Error("the role was not created");
      }
      await recordForPrincipal(tx, principal, {
        action: "role.created",
        vendorId: principal.vendorId,
        at: now,
        data: { roleId: created.id, name: created.name, permissions: created.permissions },
      });
      return created;
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? roleExists(input.name) : error;
    });
  return roleView(row, 0);
}

export async function updateRole(
  deps: Deps,
  principal: Principal,
  id: string,
  input: {
    name?: string | undefined;
    description?: string | null | undefined;
    permissions?: PermissionLevels | undefined;
  },
) {
  const levels = input.permissions === undefined ? null : levelsOfInput(input.permissions);
  if (levels) {
    assertWithinCreator(principal, levels, null);
  }
  const now = deps.now();
  const row = await deps.db
    .transaction(async (tx) => {
      const current = await findRole(tx, principal, id, true);
      if (current.archivedAt !== null) {
        throw new AppError("not_found", ROLE_NOT_FOUND);
      }
      if (levels) {
        await assertRoleEditWithinCreator(tx, principal, current, levels);
      }
      const to = {
        name: input.name ?? current.name,
        description: input.description === undefined ? current.description : input.description,
        permissions: levels ? storedPermissions(levels) : current.permissions,
      };
      const added = to.permissions.filter((entry) => !current.permissions.includes(entry));
      const removed = current.permissions.filter((entry) => !to.permissions.includes(entry));
      if (to.name === current.name && to.description === current.description && added.length + removed.length === 0) {
        return current;
      }
      if (to.name !== current.name) {
        await assertNameFree(tx, principal, to.name, current.id);
      }
      const [updated] = await tx
        .update(roleDefinitions)
        .set(to)
        .where(and(eq(roleDefinitions.vendorId, principal.vendorId), eq(roleDefinitions.id, current.id)))
        .returning();
      if (!updated) {
        throw new AppError("not_found", ROLE_NOT_FOUND);
      }
      await recordForPrincipal(tx, principal, {
        action: "role.updated",
        vendorId: principal.vendorId,
        at: now,
        data: {
          roleId: current.id,
          from: { name: current.name, description: current.description, permissions: current.permissions },
          to,
          addedPermissions: added,
          removedPermissions: removed,
        },
      });
      return updated;
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? roleExists(input.name ?? "") : error;
    });
  const counts = await grantCounts(deps.db, principal.vendorId, [row.id]);
  return roleView(row, counts.get(row.id) ?? 0);
}

export async function archiveRole(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const current = await findRole(tx, principal, id, true);
    if (current.archivedAt !== null) {
      return current;
    }
    const [archived] = await tx
      .update(roleDefinitions)
      .set({ archivedAt: now })
      .where(and(eq(roleDefinitions.vendorId, principal.vendorId), eq(roleDefinitions.id, current.id)))
      .returning();
    if (!archived) {
      throw new AppError("not_found", ROLE_NOT_FOUND);
    }
    await recordForPrincipal(tx, principal, {
      action: "role.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { roleId: current.id, archived: true },
    });
    return archived;
  });
  const counts = await grantCounts(deps.db, principal.vendorId, [row.id]);
  return roleView(row, counts.get(row.id) ?? 0);
}

function grantOfMode(principal: Principal) {
  return sql`(${productRoleGrants.subjectKind} <> 'api_key' or ${productRoleGrants.subjectId} in (select ${apiKeys.id} from ${apiKeys} where ${apiKeys.vendorId} = ${principal.vendorId} and ${apiKeys.mode} = ${principal.mode}))`;
}

export async function listGrants(
  deps: Pick<Deps, "db">,
  principal: Principal,
  request: PageRequest & {
    productId?: string | undefined;
    subjectKind?: GrantSubjectKind | undefined;
    subjectId?: string | undefined;
    customRoleId?: string | undefined;
  },
) {
  const window = await pageWindow(deps.db, request, "prg_");
  const rows = await deps.db
    .select({ grant: productRoleGrants, roleName: roleDefinitions.name })
    .from(productRoleGrants)
    .leftJoin(
      roleDefinitions,
      and(
        eq(roleDefinitions.vendorId, productRoleGrants.vendorId),
        eq(roleDefinitions.id, productRoleGrants.customRoleId),
      ),
    )
    .where(
      and(
        eq(productRoleGrants.vendorId, principal.vendorId),
        request.productId === undefined ? undefined : eq(productRoleGrants.productId, request.productId),
        request.subjectKind === undefined ? undefined : eq(productRoleGrants.subjectKind, request.subjectKind),
        request.subjectId === undefined ? undefined : eq(productRoleGrants.subjectId, request.subjectId),
        request.customRoleId === undefined ? undefined : eq(productRoleGrants.customRoleId, request.customRoleId),
        grantOfMode(principal),
        afterPosition(window, GRANTS_ORDER),
      ),
    )
    .orderBy(...orderOf(GRANTS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.grant.createdAt, id: row.grant.id }),
    (row) => grantView(row.grant, row.roleName),
  );
}

async function assertSubject(tx: Tx, principal: Principal, kind: GrantSubjectKind, subjectId: string, now: Date) {
  const missing = () =>
    new AppError("not_found", defineMessage("subjectId: the subject was not found"), {}, { setting: "subjectId" });
  if (kind === "user") {
    const [member] = await tx
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.vendorId, principal.vendorId), eq(memberships.userId, subjectId)));
    if (!member) {
      throw missing();
    }
    if (member.role === "owner") {
      throw new AppError("forbidden", defineMessage("an owner always has every product; grants do not apply"));
    }
    return;
  }
  if (kind === "scim_group") {
    const [group] = await tx
      .select({ id: scimGroups.id })
      .from(scimGroups)
      .where(and(eq(scimGroups.vendorId, principal.vendorId), eq(scimGroups.id, subjectId)));
    if (!group) {
      throw missing();
    }
    return;
  }
  const [key] = await tx
    .select({ id: apiKeys.id, expiresAt: apiKeys.expiresAt })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.vendorId, principal.vendorId),
        eq(apiKeys.id, subjectId),
        eq(apiKeys.mode, principal.mode),
        isNull(apiKeys.resellerId),
        isNull(apiKeys.revokedAt),
      ),
    );
  if (!key || (key.expiresAt !== null && key.expiresAt <= now)) {
    throw missing();
  }
}

async function levelsToGrant(
  tx: Tx,
  principal: Principal,
  input: { subjectKind: GrantSubjectKind; role?: GrantRole | undefined; customRoleId?: string | undefined },
) {
  if ((input.role === undefined) === (input.customRoleId === undefined)) {
    throw new AppError("invalid_request", defineMessage("send exactly one of role and customRoleId"));
  }
  if (input.role !== undefined) {
    return { levels: GRANT_PRESETS[input.role], roleName: null };
  }
  if (input.subjectKind === "api_key") {
    throw new AppError(
      "invalid_request",
      defineMessage("customRoleId: an API key only takes a fixed role"),
      {},
      { setting: "customRoleId" },
    );
  }
  const role = await findRole(tx, principal, input.customRoleId ?? "");
  if (role.archivedAt !== null) {
    throw new AppError("not_found", ROLE_NOT_FOUND);
  }
  return { levels: customLevels(role.permissions, false), roleName: role.name };
}

export async function createGrant(
  deps: Deps,
  principal: Principal,
  input: {
    subjectKind: GrantSubjectKind;
    subjectId: string;
    productId: string;
    role?: GrantRole | undefined;
    customRoleId?: string | undefined;
  },
) {
  const now = deps.now();
  const created = await deps.db
    .transaction(async (tx) => {
      await ownedProduct(tx, principal, input.productId);
      await assertSubject(tx, principal, input.subjectKind, input.subjectId, now);
      const { levels, roleName } = await levelsToGrant(tx, principal, input);
      assertWithinCreator(principal, levels, input.productId);
      const [row] = await tx
        .insert(productRoleGrants)
        .values({
          id: newId("prg_", now),
          vendorId: principal.vendorId,
          productId: input.productId,
          subjectKind: input.subjectKind,
          subjectId: input.subjectId,
          role: input.role ?? null,
          customRoleId: input.customRoleId ?? null,
          createdBy: principal.userId,
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the grant was not created");
      }
      await recordForPrincipal(tx, principal, {
        action: "product_grant.created",
        vendorId: principal.vendorId,
        at: now,
        data: {
          grantId: row.id,
          productId: row.productId,
          subjectKind: row.subjectKind,
          subjectId: row.subjectId,
          role: row.role,
          customRoleId: row.customRoleId,
        },
      });
      return grantView(row, roleName);
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "grant_exists",
          defineMessage("this subject already has a grant on this product"),
          {},
          { setting: "subjectId" },
        );
      }
      throw error;
    });
  return created;
}

export async function deleteGrant(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(productRoleGrants)
      .where(
        and(eq(productRoleGrants.vendorId, principal.vendorId), eq(productRoleGrants.id, id), grantOfMode(principal)),
      )
      .for("update");
    if (!found) {
      throw new AppError("not_found", GRANT_NOT_FOUND);
    }
    await assertRemovalWithinCreator(tx, principal, found);
    const [row] = await tx
      .delete(productRoleGrants)
      .where(and(eq(productRoleGrants.vendorId, principal.vendorId), eq(productRoleGrants.id, id)))
      .returning();
    if (!row) {
      throw new AppError("not_found", GRANT_NOT_FOUND);
    }
    await recordForPrincipal(tx, principal, {
      action: "product_grant.deleted",
      vendorId: principal.vendorId,
      at: now,
      data: {
        grantId: row.id,
        productId: row.productId,
        subjectKind: row.subjectKind,
        subjectId: row.subjectId,
        role: row.role,
        customRoleId: row.customRoleId,
      },
    });
  });
  return { status: true as const };
}
