import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export type PaymentLinkStatus = "open" | "paid" | "expired" | "canceled";
export type PaymentLinkTerm = "subscription" | "fixed" | "perpetual";
export type Interval = "P1M" | "P3M" | "P6M" | "P1Y";

export interface PaymentLink {
  id: string;
  productId: string;
  customerId: string;
  contactId: string;
  status: PaymentLinkStatus;
  quote: {
    planId: string;
    licenseId: string | null;
    term: PaymentLinkTerm;
    interval: Interval | null;
    amount: number;
    currency: string;
    description: string | null;
  };
  orderId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface PaymentLinkCreated {
  paymentLink: PaymentLink;
  url: string;
}

export const PAYMENT_LINKS_KEY = ["payment-links"] as const;

export const paymentLinksQuery = (productId: string | null, status: PaymentLinkStatus | "") =>
  pagedQuery<PaymentLink>(
    [...PAYMENT_LINKS_KEY, productId, status],
    withQuery("/v1/payment-links", { productId, status }),
  );
