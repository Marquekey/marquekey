import type { Db, Tx } from "@marquekey/db";
import { productModes, products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { stripeConnections } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Principal, RowLock } from "./context.ts";
import { environmentArchived } from "./environments.ts";
import { AppError, notFound } from "./errors.ts";
import type { ServedSite } from "./host-routing.ts";

type ProductModeScope = { vendorId: string; productId: string; mode: string };

export type ProductRow = typeof products.$inferSelect;

export async function ownedProduct(
  db: Db | Tx,
  principal: Pick<Principal, "vendorId" | "apiKey" | "productIds" | "archivedProductIds"> & {
    resellerId?: string | null;
    mode?: string | undefined;
  },
  id: string,
  lock: RowLock = "none",
): Promise<ProductRow> {
  const ids = principal.productIds;
  const query = db
    .select()
    .from(products)
    .where(
      and(
        eq(products.vendorId, principal.vendorId),
        eq(products.id, id),
        principal.resellerId
          ? sql`${products.id} in (select ${resellers.productId} from ${resellers} where ${resellers.vendorId} = ${principal.vendorId} and ${resellers.id} = ${principal.resellerId})`
          : undefined,
      ),
    );
  const [row] = lock === "none" ? await query : await query.for(lock);
  if (!row || (ids && !ids.includes(row.id))) {
    throw notFound("product");
  }
  if (principal.mode !== undefined && isEnvironmentMode(principal.mode)) {
    const [environment] = await db
      .select({ mode: productModes.mode })
      .from(productModes)
      .where(
        and(
          eq(productModes.vendorId, principal.vendorId),
          eq(productModes.productId, id),
          eq(productModes.mode, principal.mode),
        ),
      );
    if (!environment) {
      throw notFound("product");
    }
  }
  assertProductWritable(principal, row.id);
  return row;
}

export function assertProductWritable(principal: Pick<Principal, "archivedProductIds">, productId: string) {
  if (principal.archivedProductIds?.includes(productId)) {
    throw environmentArchived();
  }
}

export async function productOfSite(
  db: Db | Tx,
  site: Pick<ServedSite, "vendorId" | "productId">,
  ref: string | undefined,
): Promise<ProductRow> {
  const rows = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.vendorId, site.vendorId),
        isNull(products.archivedAt),
        site.productId === null ? undefined : eq(products.id, site.productId),
        ref === undefined ? undefined : or(eq(products.id, ref), eq(products.slug, ref)),
      ),
    )
    .orderBy(asc(products.createdAt), asc(products.id))
    .limit(2);
  const [first, second] = rows;
  if (ref === undefined && second) {
    throw new AppError(
      "product_required",
      defineMessage("this host serves several products: send the product id or slug"),
    );
  }
  if (!first) {
    throw notFound("product");
  }
  return first;
}

function siteProductMatch(site: Pick<ServedSite, "productId">, ref: string | undefined) {
  if (site.productId !== null) {
    return eq(products.id, site.productId);
  }
  if (ref === undefined) {
    return null;
  }
  return and(isNull(products.archivedAt), or(eq(products.id, ref), eq(products.slug, ref)));
}

export async function productOfSiteOrNone(
  db: Db | Tx,
  site: Pick<ServedSite, "vendorId" | "productId">,
  ref: string | undefined,
): Promise<ProductRow | null> {
  const match = siteProductMatch(site, ref);
  if (match === null) {
    return null;
  }
  const [row] = await db
    .select()
    .from(products)
    .where(and(eq(products.vendorId, site.vendorId), match))
    .orderBy(asc(products.createdAt), asc(products.id))
    .limit(1);
  return row ?? null;
}

export async function productStripeConnection(db: Db | Tx, scope: ProductModeScope) {
  const [row] = await db
    .select({ wentLiveAt: productModes.wentLiveAt, connection: stripeConnections })
    .from(productModes)
    .leftJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, productModes.vendorId),
        eq(stripeConnections.mode, productModes.mode),
        eq(stripeConnections.id, productModes.stripeConnectionId),
      ),
    )
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.productId, scope.productId),
        eq(productModes.mode, scope.mode),
      ),
    );
  return row;
}

export async function readyStripeConnection(db: Db | Tx, scope: ProductModeScope) {
  const row = await productStripeConnection(db, scope);
  const connection = row?.connection;
  if (connection?.status !== "active" || (scope.mode === "live" && row?.wentLiveAt === null)) {
    throw new AppError("store_not_configured", defineMessage("this store cannot take payments right now"));
  }
  return connection;
}

export async function vendorOfProduct(db: Db | Tx, productId: string): Promise<string | null> {
  const [row] = await db.execute<{ vendorId: string | null }>(
    sql`select product_vendor_id(${productId}) as "vendorId"`,
  );
  return row?.vendorId ?? null;
}
