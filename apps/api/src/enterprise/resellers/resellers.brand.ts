import type { Db, Tx } from "@marquekey/db";
import { productHosts } from "@marquekey/db/product-hosts";
import { productModes } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { stripeConnections } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import type { Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";

export interface ResellerStoreScope {
  vendorId: string;
  productId: string;
  mode: string;
  resellerId: string;
}

const checkoutClosed = () =>
  new AppError("reseller_checkout_closed", defineMessage("this store does not take new purchases right now"));

async function hasVerifiedHost(db: Db | Tx, scope: ResellerStoreScope): Promise<boolean> {
  const [host] = await db
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, scope.vendorId),
        eq(productHosts.productId, scope.productId),
        eq(productHosts.resellerId, scope.resellerId),
        isNotNull(productHosts.verifiedAt),
        isNull(productHosts.retiredAt),
      ),
    )
    .limit(1);
  return host !== undefined;
}

export async function assertResellerCheckoutOpen(deps: Deps, scope: ResellerStoreScope, purchase: "new" | "existing") {
  const [reseller] = await deps.db
    .select({ status: resellers.status, topology: resellers.topology })
    .from(resellers)
    .where(
      and(eq(resellers.vendorId, scope.vendorId), eq(resellers.mode, scope.mode), eq(resellers.id, scope.resellerId)),
    );
  if (reseller?.topology !== "tenant" || reseller.status === "ended") {
    throw checkoutClosed();
  }
  if (purchase === "existing") {
    return;
  }
  const canIssue =
    reseller.status === "active" &&
    (await capabilityStatus(deps, "resellers.issuers", scope.vendorId)) === "enabled" &&
    (await hasVerifiedHost(deps.db, scope));
  if (!canIssue) {
    throw checkoutClosed();
  }
}

export async function resellerStripeConnection(db: Db | Tx, scope: ResellerStoreScope) {
  const [row] = await db
    .select({ connection: stripeConnections, wentLiveAt: productModes.wentLiveAt })
    .from(stripeConnections)
    .innerJoin(
      productModes,
      and(
        eq(productModes.vendorId, stripeConnections.vendorId),
        eq(productModes.mode, stripeConnections.mode),
        eq(productModes.productId, scope.productId),
      ),
    )
    .where(
      and(
        eq(stripeConnections.vendorId, scope.vendorId),
        eq(stripeConnections.mode, scope.mode),
        eq(stripeConnections.resellerId, scope.resellerId),
        eq(stripeConnections.status, "active"),
      ),
    )
    .orderBy(desc(stripeConnections.connectedAt), desc(stripeConnections.id))
    .limit(1);
  if (!row || (scope.mode === "live" && row.wentLiveAt === null)) {
    throw new AppError("store_not_configured", defineMessage("this store cannot take payments right now"));
  }
  return row.connection;
}
