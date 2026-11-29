import { brands } from "@marquekey/db/brands";
import { brandAssignments } from "@marquekey/db/enterprise/brands";
import { products } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import type { BaseDeps, Principal } from "../../infra/context.ts";
import { AppError, notFound } from "../../infra/errors.ts";

export interface AssignmentInput {
  locale: string | null;
  brandId: string;
}

function assertVendorWide(principal: Principal) {
  if (principal.resellerId !== null || principal.productIds) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

async function assertProduct(db: BaseDeps["db"], principal: Principal, productId: string) {
  const [product] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.vendorId, principal.vendorId), eq(products.id, productId)));
  if (!product) {
    throw notFound("product");
  }
}

async function readAssignments(db: BaseDeps["db"], principal: Principal, productId: string) {
  const rows = await db
    .select({ locale: brandAssignments.locale, brandId: brandAssignments.brandId })
    .from(brandAssignments)
    .where(and(eq(brandAssignments.vendorId, principal.vendorId), eq(brandAssignments.productId, productId)))
    .orderBy(asc(brandAssignments.locale));
  return { data: rows };
}

export async function listAssignments(deps: BaseDeps, principal: Principal, productId: string) {
  assertVendorWide(principal);
  await assertProduct(deps.db, principal, productId);
  return readAssignments(deps.db, principal, productId);
}

export async function replaceAssignments(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  input: AssignmentInput[],
) {
  assertVendorWide(principal);
  const locales = input.map((row) => row.locale);
  if (new Set(locales).size !== locales.length) {
    throw new AppError(
      "invalid_request",
      defineMessage("assignments: each locale can be assigned only once"),
      {},
      { setting: "assignments" },
    );
  }
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    await assertProduct(tx, principal, productId);
    const brandIds = [...new Set(input.map((row) => row.brandId))];
    if (brandIds.length > 0) {
      const found = await tx
        .select({ id: brands.id })
        .from(brands)
        .where(and(eq(brands.vendorId, principal.vendorId), isNull(brands.resellerId), inArray(brands.id, brandIds)));
      if (found.length !== brandIds.length) {
        throw new AppError("not_found", defineMessage("brand not found"));
      }
    }
    await tx
      .delete(brandAssignments)
      .where(and(eq(brandAssignments.vendorId, principal.vendorId), eq(brandAssignments.productId, productId)));
    if (input.length > 0) {
      await tx.insert(brandAssignments).values(
        input.map((row) => ({
          vendorId: principal.vendorId,
          productId,
          locale: row.locale,
          brandId: row.brandId,
          createdAt: now,
        })),
      );
    }
    await recordForPrincipal(tx, principal, {
      action: "brand.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { change: "assignments", productId, assignments: input.length },
    });
    return readAssignments(tx, principal, productId);
  });
}
