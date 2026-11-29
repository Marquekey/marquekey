import { orders } from "@marquekey/db/orders";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { resellerMatches } from "../infra/scope.ts";
import { requireStoreCustomer, storeHostOf } from "../store-accounts/store-accounts.session.ts";
import type { StoreRequest } from "./orders.checkout.ts";

type OrderRow = typeof orders.$inferSelect;

export function orderInstance(order: Pick<OrderRow, "terms">): string | null {
  const request = order.terms.request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const { instance, targetLicenseId } = request as Record<string, unknown>;
  return typeof instance === "string" && (targetLicenseId === null || targetLicenseId === undefined) ? instance : null;
}

export async function getStoreOrder(deps: BaseDeps, request: StoreRequest, orderId: string) {
  const host = await storeHostOf(deps, request.hostname, request.access);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  const [order] = await deps.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, host.vendorId),
        host.productId === null ? undefined : eq(orders.productId, host.productId),
        eq(orders.mode, host.mode),
        resellerMatches(orders.resellerId, host),
        eq(orders.storeCustomerId, buyer.id),
        eq(orders.id, orderId),
      ),
    );
  if (!order) {
    throw new AppError("not_found", defineMessage("order not found"));
  }
  return {
    id: order.id,
    kind: order.kind,
    status: order.status,
    amount: order.amount,
    currency: order.currency,
    licenseId: order.licenseId,
    instance: orderInstance(order),
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
  };
}
