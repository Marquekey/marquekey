import { addDays } from "@marquekey/platform/time";
import { paddleSignature } from "../paddle.ts";

export const PADDLE_FIXTURE_ORIGIN = {
  recordedFromSandbox: false,
  derivedFrom: [
    "https://developer.paddle.com/webhooks/about/how-webhooks-work",
    "https://developer.paddle.com/webhooks/about/signature-verification",
    "https://developer.paddle.com/webhooks/transactions/transaction-completed",
    "https://developer.paddle.com/webhooks/subscriptions/subscription-created",
    "https://developer.paddle.com/webhooks/adjustments/adjustment-updated",
    "https://developer.paddle.com/api-reference/transactions/get-transaction",
    "https://developer.paddle.com/api-reference/subscriptions/get-subscription",
  ],
} as const;

export type PaddleEntity = Record<string, unknown>;

export interface PaddleCycle {
  interval: "day" | "week" | "month" | "year";
  frequency: number;
}

export interface PaddleEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  notification_id: string;
  data: PaddleEntity;
}

export const paddleTime = (at: Date) => at.toISOString().replace("Z", "000Z");

export function addCycle(at: Date, cycle: PaddleCycle): Date {
  const next = new Date(at);
  if (cycle.interval === "day") {
    return addDays(at, cycle.frequency);
  }
  if (cycle.interval === "week") {
    return addDays(at, cycle.frequency * 7);
  }
  if (cycle.interval === "month") {
    next.setUTCMonth(next.getUTCMonth() + cycle.frequency);
    return next;
  }
  next.setUTCFullYear(next.getUTCFullYear() + cycle.frequency);
  return next;
}

export function paddleProduct(id: string, name: string, at: Date): PaddleEntity {
  return {
    id,
    name,
    type: "standard",
    tax_category: "standard",
    description: `${name} license`,
    image_url: null,
    custom_data: null,
    status: "active",
    import_meta: null,
    created_at: paddleTime(at),
    updated_at: paddleTime(at),
  };
}

export function paddlePrice(
  values: { id: string; productId: string; name: string; amount: number; currency?: string },
  cycle: PaddleCycle | null,
  at: Date,
  trial: PaddleCycle | null = null,
): PaddleEntity {
  return {
    id: values.id,
    product_id: values.productId,
    type: "standard",
    description: values.name,
    name: values.name,
    billing_cycle: cycle,
    trial_period: trial ? { ...trial, requires_payment_method: true } : null,
    tax_mode: "account_setting",
    unit_price: { amount: String(values.amount), currency_code: values.currency ?? "USD" },
    unit_price_overrides: [],
    quantity: { minimum: 1, maximum: 100 },
    status: "active",
    custom_data: null,
    import_meta: null,
    created_at: paddleTime(at),
    updated_at: paddleTime(at),
  };
}

export function paddleCustomer(id: string, email: string, name: string | null, at: Date): PaddleEntity {
  return {
    id,
    name,
    email,
    marketing_consent: false,
    status: "active",
    custom_data: null,
    locale: "en",
    created_at: paddleTime(at),
    updated_at: paddleTime(at),
    import_meta: null,
  };
}

export interface TransactionValues {
  id: string;
  status: "draft" | "ready" | "billed" | "paid" | "completed" | "canceled" | "past_due";
  origin: "web" | "api" | "subscription_recurring" | "subscription_update" | "subscription_charge";
  customerId: string | null;
  addressId: string | null;
  subscriptionId: string | null;
  invoiceId: string | null;
  price: PaddleEntity;
  product: PaddleEntity;
  quantity: number;
  unitAmount: number;
  customData: PaddleEntity | null;
  period: { startsAt: Date; endsAt: Date } | null;
  at: Date;
}

export function paddleTransaction(values: TransactionValues): PaddleEntity {
  const subtotal = values.unitAmount * values.quantity;
  const tax = Math.round(subtotal / 10);
  const total = subtotal + tax;
  const fee = Math.round(total / 20);
  const currency = (values.price.unit_price as { currency_code: string }).currency_code;
  const isPaid = values.status === "paid" || values.status === "completed";
  const lineTotals = { subtotal: String(subtotal), tax: String(tax), discount: "0", total: String(total) };
  return {
    id: values.id,
    status: values.status,
    customer_id: values.customerId,
    address_id: values.addressId,
    business_id: null,
    custom_data: values.customData,
    origin: values.origin,
    collection_mode: "automatic",
    subscription_id: values.subscriptionId,
    invoice_id: values.invoiceId,
    invoice_number: values.invoiceId ? `325-${values.id.slice(-5)}` : null,
    billing_details: null,
    billing_period: values.period
      ? { starts_at: paddleTime(values.period.startsAt), ends_at: paddleTime(values.period.endsAt) }
      : null,
    currency_code: currency,
    discount_id: null,
    created_at: paddleTime(values.at),
    updated_at: paddleTime(values.at),
    billed_at: isPaid ? paddleTime(values.at) : null,
    revised_at: null,
    items: [{ price: values.price, quantity: values.quantity, proration: null }],
    details: {
      tax_rates_used: [{ tax_rate: "0.1", totals: lineTotals }],
      totals: {
        subtotal: String(subtotal),
        tax: String(tax),
        discount: "0",
        total: String(total),
        grand_total: String(total),
        grand_total_tax: String(tax),
        fee: isPaid ? String(fee) : null,
        earnings: isPaid ? String(total - fee) : null,
        credit: "0",
        credit_to_balance: "0",
        balance: isPaid ? "0" : String(total),
        currency_code: currency,
      },
      adjusted_totals: {
        subtotal: String(subtotal),
        tax: String(tax),
        total: String(total),
        grand_total: String(total),
        grand_total_tax: String(tax),
        fee: isPaid ? String(fee) : null,
        retained_fee: "0",
        earnings: isPaid ? String(total - fee) : null,
        currency_code: currency,
      },
      payout_totals: null,
      adjusted_payout_totals: null,
      line_items: [
        {
          id: `txnitm_${values.id.slice(4)}`,
          price_id: values.price.id,
          quantity: values.quantity,
          proration: null,
          tax_rate: "0.1",
          unit_totals: {
            subtotal: String(values.unitAmount),
            tax: String(Math.round(values.unitAmount / 10)),
            discount: "0",
            total: String(values.unitAmount + Math.round(values.unitAmount / 10)),
          },
          totals: lineTotals,
          product: values.product,
        },
      ],
    },
    payments: isPaid
      ? [
          {
            payment_attempt_id: `0a1b2c3d-${values.id.slice(-12)}`,
            stored_payment_method_id: `0f1e2d3c-${values.id.slice(-12)}`,
            amount: String(total),
            status: "captured",
            error_code: null,
            method_details: { type: "card", card: { type: "visa", last4: "4242", expiry_month: 1, expiry_year: 2030 } },
            created_at: paddleTime(values.at),
            captured_at: paddleTime(values.at),
          },
        ]
      : [],
    checkout: values.origin === "web" ? { url: `https://example.com/pay?_ptxn=${values.id}` } : null,
  };
}

export interface SubscriptionValues {
  id: string;
  status: "active" | "canceled" | "past_due" | "paused" | "trialing";
  customerId: string;
  addressId: string;
  transactionId: string;
  price: PaddleEntity;
  product: PaddleEntity;
  quantity: number;
  customData: PaddleEntity | null;
  startedAt: Date;
  firstBilledAt: Date | null;
  period: { startsAt: Date; endsAt: Date } | null;
  scheduledChange: { action: "cancel" | "pause"; effectiveAt: Date } | null;
  canceledAt: Date | null;
  at: Date;
}

export function paddleSubscription(values: SubscriptionValues): PaddleEntity {
  const cycle = values.price.billing_cycle as PaddleCycle;
  const nextBilledAt = values.status === "canceled" || !values.period ? null : paddleTime(values.period.endsAt);
  const managementBase = `https://customer-portal.paddle.com/cpl_01kdxportal0000000000000000?subscription_id=${values.id}`;
  return {
    id: values.id,
    status: values.status,
    customer_id: values.customerId,
    address_id: values.addressId,
    business_id: null,
    currency_code: (values.price.unit_price as { currency_code: string }).currency_code,
    created_at: paddleTime(values.startedAt),
    updated_at: paddleTime(values.at),
    started_at: paddleTime(values.startedAt),
    first_billed_at: values.firstBilledAt ? paddleTime(values.firstBilledAt) : null,
    next_billed_at: nextBilledAt,
    paused_at: null,
    canceled_at: values.canceledAt ? paddleTime(values.canceledAt) : null,
    discount: null,
    collection_mode: "automatic",
    billing_details: null,
    current_billing_period: values.period
      ? { starts_at: paddleTime(values.period.startsAt), ends_at: paddleTime(values.period.endsAt) }
      : null,
    billing_cycle: cycle,
    scheduled_change: values.scheduledChange
      ? {
          action: values.scheduledChange.action,
          effective_at: paddleTime(values.scheduledChange.effectiveAt),
          resume_at: null,
        }
      : null,
    management_urls: {
      update_payment_method: `${managementBase}&action=update_subscription_payment_method`,
      cancel: `${managementBase}&action=cancel_subscription`,
    },
    items: [
      {
        status: values.status === "trialing" ? "trialing" : "active",
        quantity: values.quantity,
        recurring: true,
        created_at: paddleTime(values.startedAt),
        updated_at: paddleTime(values.at),
        previously_billed_at: values.period ? paddleTime(values.period.startsAt) : null,
        next_billed_at: nextBilledAt,
        trial_dates:
          values.status === "trialing" && values.period
            ? { starts_at: paddleTime(values.period.startsAt), ends_at: paddleTime(values.period.endsAt) }
            : null,
        price: values.price,
        product: values.product,
      },
    ],
    custom_data: values.customData,
    import_meta: null,
    consent_requirements: [],
    transaction_id: values.transactionId,
  };
}

export interface AdjustmentValues {
  id: string;
  action: "refund" | "chargeback" | "credit" | "chargeback_warning";
  status: "pending_approval" | "approved" | "rejected" | "reversed";
  transaction: PaddleEntity;
  amount: number;
  at: Date;
}

export function paddleAdjustment(values: AdjustmentValues): PaddleEntity {
  const totals = (values.transaction.details as { totals: { grand_total: string; currency_code: string } }).totals;
  const isFull = values.amount >= Number(totals.grand_total);
  const tax = Math.round(values.amount / 11);
  const fee = Math.round(values.amount / 20);
  const lineItem = (values.transaction.details as { line_items: { id: string }[] }).line_items[0];
  return {
    id: values.id,
    action: values.action,
    type: isFull ? "full" : "partial",
    transaction_id: values.transaction.id,
    subscription_id: values.transaction.subscription_id,
    customer_id: values.transaction.customer_id,
    reason: values.action === "refund" ? "requested_by_customer" : "chargeback",
    credit_applied_to_balance: null,
    currency_code: totals.currency_code,
    status: values.status,
    items: [
      {
        id: `adjitm_${values.id.slice(4)}`,
        item_id: lineItem?.id,
        type: isFull ? "full" : "partial",
        amount: String(values.amount),
        proration: null,
        totals: { subtotal: String(values.amount - tax), tax: String(tax), total: String(values.amount) },
      },
    ],
    totals: {
      subtotal: String(values.amount - tax),
      tax: String(tax),
      total: String(values.amount),
      fee: String(fee),
      retained_fee: "0",
      earnings: String(values.amount - tax - fee),
      currency_code: totals.currency_code,
    },
    payout_totals: {
      subtotal: String(values.amount - tax),
      tax: String(tax),
      total: String(values.amount),
      fee: String(fee),
      retained_fee: "0",
      chargeback_fee: { amount: "0", original: null },
      earnings: String(values.amount - tax - fee),
      currency_code: totals.currency_code,
    },
    tax_rates_used: null,
    created_at: paddleTime(values.at),
    updated_at: paddleTime(values.at),
  };
}

export function paddleEvent(
  id: string,
  notificationId: string,
  type: string,
  data: PaddleEntity,
  at: Date,
): PaddleEvent {
  return {
    event_id: id,
    event_type: type,
    occurred_at: paddleTime(at),
    notification_id: notificationId,
    data: structuredClone(data),
  };
}

export function signedPaddle(secret: string, event: PaddleEvent, at: Date) {
  const body = JSON.stringify(event, null, 2);
  const timestamp = Math.floor(at.getTime() / 1000);
  return { body, signature: `ts=${timestamp};h1=${paddleSignature(secret, timestamp, body)}` };
}
