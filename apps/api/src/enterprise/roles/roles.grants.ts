import type { Db, Tx } from "@marquekey/db";
import { productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { scimGroupMembers } from "@marquekey/db/enterprise/scim";
import { products } from "@marquekey/db/products";
import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import type { GrantLevels, Principal, ProductGrants } from "../../infra/context.ts";
import { customLevels, GRANT_PRESETS, mergeLevels, type ProductReach } from "../../permissions/permissions.service.ts";

type GrantRow = {
  productId: string;
  subjectKind: string;
  role: keyof typeof GRANT_PRESETS | null;
  permissions: string[] | null;
  archivedAt: Date | null;
};

export function levelsOfGrant(row: Pick<GrantRow, "role" | "permissions" | "archivedAt">): GrantLevels {
  return row.role ? GRANT_PRESETS[row.role] : customLevels(row.permissions ?? [], row.archivedAt !== null);
}

function collect(rows: readonly GrantRow[]): Map<string, GrantLevels> {
  const byProduct = new Map<string, GrantLevels>();
  for (const row of rows) {
    const levels = levelsOfGrant(row);
    const known = byProduct.get(row.productId);
    byProduct.set(row.productId, known ? mergeLevels(known, levels) : levels);
  }
  return byProduct;
}

export async function productGrantsOf(
  db: Db | Tx,
  principal: Pick<Principal, "vendorId" | "userId" | "resellerId" | "breakGlass" | "apiKey" | "role">,
): Promise<ProductGrants | null> {
  if (principal.resellerId !== null || principal.breakGlass !== null) {
    return null;
  }
  const isOwner = principal.role === "owner";
  const groups = db
    .select({ id: scimGroupMembers.scimGroupId })
    .from(scimGroupMembers)
    .where(and(eq(scimGroupMembers.vendorId, principal.vendorId), eq(scimGroupMembers.userId, principal.userId)));
  const rows = await db
    .select({
      productId: productRoleGrants.productId,
      subjectKind: productRoleGrants.subjectKind,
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
        eq(productRoleGrants.vendorId, principal.vendorId),
        or(
          isOwner
            ? sql`false`
            : and(eq(productRoleGrants.subjectKind, "user"), eq(productRoleGrants.subjectId, principal.userId)),
          isOwner
            ? sql`false`
            : and(eq(productRoleGrants.subjectKind, "scim_group"), inArray(productRoleGrants.subjectId, groups)),
          principal.apiKey
            ? and(eq(productRoleGrants.subjectKind, "api_key"), eq(productRoleGrants.subjectId, principal.apiKey.id))
            : sql`false`,
        ),
      ),
    );
  if (rows.length === 0) {
    return null;
  }
  const keyRows = rows.filter((row) => row.subjectKind === "api_key");
  return {
    user: collect(rows.filter((row) => row.subjectKind !== "api_key")),
    key: keyRows.length > 0 ? collect(keyRows) : null,
  };
}

export async function productIdsOfReach(
  db: Db | Tx,
  vendorId: string,
  reach: ProductReach,
): Promise<readonly string[] | null> {
  if (reach === null) {
    return null;
  }
  if ("only" in reach) {
    return [...reach.only];
  }
  const rows = await db
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        eq(products.vendorId, vendorId),
        reach.except.size > 0 ? notInArray(products.id, [...reach.except]) : undefined,
      ),
    );
  return rows.map((row) => row.id);
}

export async function deleteGrantsOfSubject(
  tx: Tx,
  scope: { vendorId: string; subjectKind: "user" | "scim_group" | "api_key"; subjectId: string },
) {
  return tx
    .delete(productRoleGrants)
    .where(
      and(
        eq(productRoleGrants.vendorId, scope.vendorId),
        eq(productRoleGrants.subjectKind, scope.subjectKind),
        eq(productRoleGrants.subjectId, scope.subjectId),
      ),
    )
    .returning({ id: productRoleGrants.id, productId: productRoleGrants.productId });
}
