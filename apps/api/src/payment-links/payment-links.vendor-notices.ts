import type { Tx } from "@marquekey/db";
import type { paymentLinks } from "@marquekey/db/payment-links";
import { customerName } from "../customers/customers.service.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { productForDocument } from "../products/products.service.ts";

type LinkScope = Pick<typeof paymentLinks.$inferSelect, "vendorId" | "productId" | "mode" | "id" | "customerId">;

async function base(tx: Tx, link: LinkScope) {
  const [product, name] = await Promise.all([
    productForDocument(tx, link.vendorId, link.productId),
    customerName(tx, { vendorId: link.vendorId, mode: link.mode, customerId: link.customerId }),
  ]);
  return {
    vendorId: link.vendorId,
    resellerId: null,
    mode: modeOf(link.mode),
    subject: { type: "customer", ref: link.customerId, name: name ?? link.customerId },
    productName: product?.name ?? "",
  };
}

export async function noticeLinkPaid(tx: Tx, link: LinkScope, orderId: string, at: Date) {
  const { productName, ...shared } = await base(tx, link);
  await emitNotice(tx, {
    type: "payment_link.paid",
    ...shared,
    data: { paymentLinkId: link.id, orderId, productName },
    dedupeKey: `payment_link.paid:${link.id}`,
    at,
  });
}

export async function noticeLinkExpired(tx: Tx, link: LinkScope, expiresAt: Date, at: Date) {
  const { productName, ...shared } = await base(tx, link);
  await emitNotice(tx, {
    type: "payment_link.expired",
    ...shared,
    data: { paymentLinkId: link.id, productName, expiresAt: expiresAt.toISOString() },
    dedupeKey: `payment_link.expired:${link.id}`,
    at,
  });
}
