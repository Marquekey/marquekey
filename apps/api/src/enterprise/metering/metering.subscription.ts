import { usageMeters } from "@marquekey/db/meters";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { SOURCE_LOCALE } from "@marquekey/i18n";
import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import type { Deps } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { failureOf } from "../../infra/errors.ts";
import { type FormParams, METER_PRODUCT_KIND, type StripeClient, type StripeSubscription } from "../../infra/stripe.ts";
import { connectionClient } from "../../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES, requestSync } from "../../subscriptions/subscriptions.service.ts";
import { periodUnitPrice } from "../../usage/usage.periods.ts";
import type { MeterRow, PeriodRow } from "../../usage/usage.rollup.ts";

type Item = StripeSubscription["items"]["data"][number];

interface MeterScope {
  vendorId: string;
  productId: string;
  mode: string;
}

export interface IntervalTerms {
  currency: string;
  months: number;
  discountPercent: number;
}

export interface MeterRenewal {
  itemId: string | null;
  quantity: number;
  billedQuantity: number;
  unitPrice: number | null;
  adjustment: { units: number; amount: number } | null;
  nextPrepaid: number;
}

const recurringOf = (months: number) => ({ interval: "month", interval_count: months });

export async function meterProductOf(
  deps: Deps,
  client: StripeClient,
  connectionId: string,
  meter: MeterRow,
): Promise<string> {
  const known = meter.stripeProductIds[connectionId];
  if (known !== undefined) {
    return known;
  }
  const created = await client.createProduct(
    {
      name: meter.labels[SOURCE_LOCALE] ?? Object.values(meter.labels)[0] ?? meter.key,
      metadata: { marquekey_kind: METER_PRODUCT_KIND, meterId: meter.id },
    },
    `${meter.id}:${connectionId}:product`,
  );
  const where = and(eq(usageMeters.vendorId, meter.vendorId), eq(usageMeters.id, meter.id));
  await deps.db
    .update(usageMeters)
    .set({
      stripeProductIds: sql`${usageMeters.stripeProductIds} || jsonb_build_object(${connectionId}::text, ${created.id}::text)`,
    })
    .where(and(where, sql`${usageMeters.stripeProductIds} ->> ${connectionId} is null`));
  const [stored] = await deps.db.select({ productIds: usageMeters.stripeProductIds }).from(usageMeters).where(where);
  return stored?.productIds[connectionId] ?? created.id;
}

export async function meterCheckoutLines(
  deps: Deps,
  client: StripeClient,
  connectionId: string,
  scope: MeterScope,
  terms: IntervalTerms,
) {
  if ((await capabilityStatus(deps, "usage.metering", scope.vendorId)) !== "enabled") {
    return [];
  }
  const meters = await deps.db
    .select()
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, scope.vendorId),
        eq(usageMeters.productId, scope.productId),
        eq(usageMeters.mode, scope.mode),
        eq(usageMeters.status, "active"),
        isNotNull(usageMeters.unitAmount),
        gt(usageMeters.minQuantity, 0),
      ),
    );
  const lines = [];
  for (const meter of meters) {
    lines.push({
      quantity: meter.minQuantity,
      price_data: {
        currency: terms.currency,
        unit_amount: periodUnitPrice({ ...terms, unitAmount: meter.unitAmount }) ?? 0,
        recurring: recurringOf(terms.months),
        product: await meterProductOf(deps, client, connectionId, meter),
      },
    });
  }
  return lines;
}

export async function meterLinesForInterval(
  deps: Deps,
  connection: { id: string; vendorId: string },
  meterItems: readonly Item[],
  terms: IntervalTerms,
): Promise<FormParams[]> {
  if (meterItems.length === 0) {
    return [];
  }
  const meters = await deps.db
    .select()
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, connection.vendorId),
        inArray(
          usageMeters.id,
          meterItems.map((item) => item.price.product.metadata.meterId ?? ""),
        ),
      ),
    );
  return meterItems.map((item) => {
    const meter = meters.find((row) => row.stripeProductIds[connection.id] === item.price.product.id);
    const months = item.price.recurring?.interval_count ?? 1;
    const unitPrice =
      periodUnitPrice({ ...terms, unitAmount: meter?.unitAmount ?? null }) ??
      Math.round(((item.price.unit_amount ?? 0) * terms.months) / months);
    return {
      id: item.id,
      price_data: {
        currency: terms.currency,
        unit_amount: unitPrice,
        recurring: recurringOf(terms.months),
        product: item.price.product.id,
      },
    };
  });
}

function targetQuantity(meter: MeterRow, closing: PeriodRow, fallback: number): number {
  if (!meter.adjustNextPeriod) {
    return fallback;
  }
  const value = closing.overrideValue ?? closing.observedMax;
  const wanted = Math.max(meter.minQuantity, Math.ceil(value - closing.included));
  return meter.maxQuantity === null ? wanted : Math.min(meter.maxQuantity, wanted);
}

export async function renewMeterItem(
  deps: Deps,
  input: {
    client: StripeClient;
    connectionId: string;
    currency: string;
    subscription: StripeSubscription;
    meter: MeterRow;
    closing: PeriodRow;
    next: PeriodRow;
    billedQuantity: number;
  },
): Promise<MeterRenewal> {
  const { client, meter, closing, next, billedQuantity } = input;
  const unitPrice = periodUnitPrice(next);
  const productId = meter.stripeProductIds[input.connectionId];
  const current = input.subscription.items.data.find((item) => item.price.product.id === productId) ?? null;
  if (unitPrice === null) {
    return {
      itemId: current?.id ?? null,
      quantity: billedQuantity,
      billedQuantity,
      unitPrice,
      adjustment: null,
      nextPrepaid: billedQuantity,
    };
  }
  const quantity = targetQuantity(meter, closing, current?.quantity ?? 0);
  const priceData = {
    currency: input.currency,
    unit_amount: unitPrice,
    recurring: recurringOf(next.months),
    product: current?.price.product.id ?? (await meterProductOf(deps, client, input.connectionId, meter)),
  };
  const key = `${closing.id}:meter_item`;
  let itemId = current?.id ?? null;
  if (current === null && quantity > 0) {
    const params = { subscription: input.subscription.id, quantity, price_data: priceData, proration_behavior: "none" };
    itemId = (await client.createSubscriptionItem(params, key)).id;
  }
  const isRepriced =
    current !== null &&
    (current.price.unit_amount !== unitPrice ||
      (current.price.recurring?.interval_count ?? next.months) !== next.months);
  const changes = {
    ...(current !== null && current.quantity !== quantity ? { quantity } : {}),
    ...(isRepriced ? { price_data: priceData } : {}),
  };
  if (current !== null && Object.keys(changes).length > 0) {
    await client.updateSubscriptionItem(current.id, { ...changes, proration_behavior: "none" }, key);
  }
  const raised = quantity - billedQuantity;
  return {
    itemId,
    quantity,
    billedQuantity,
    unitPrice,
    adjustment: raised > 0 ? { units: raised, amount: raised * unitPrice } : null,
    nextPrepaid: Math.max(quantity, billedQuantity),
  };
}

export async function removeMeterItems(deps: Deps, meter: MeterScope & { id: string }) {
  const rows = await deps.db
    .select({ subscription: subscriptions, connection: stripeConnections })
    .from(subscriptions)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, subscriptions.vendorId),
        eq(stripeConnections.mode, subscriptions.mode),
        eq(stripeConnections.id, subscriptions.stripeConnectionId),
      ),
    )
    .where(
      and(
        eq(subscriptions.vendorId, meter.vendorId),
        eq(subscriptions.productId, meter.productId),
        eq(subscriptions.mode, meter.mode),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
        sql`${subscriptions.meterItems} ->> ${meter.id} is not null`,
        eq(stripeConnections.status, "active"),
      ),
    );
  for (const { subscription, connection } of rows) {
    const itemId = subscription.meterItems[meter.id] as string;
    try {
      const client = await connectionClient(deps, connection);
      await client.deleteSubscriptionItem(
        itemId,
        { proration_behavior: "none" },
        `${meter.id}:${itemId}:remove:${deps.now().getTime()}`,
      );
      await deps.db.transaction((tx) => requestSync(tx, connection, subscription.stripeSubscriptionId, deps.now()));
    } catch (error) {
      deps.log("metering.meter_item_remove_failed", {
        meterId: meter.id,
        subscriptionId: subscription.id,
        ...failureOf(error),
      });
    }
  }
}

export async function retryMeterItemRemovals(deps: Deps): Promise<number> {
  const meters = await deps.db
    .selectDistinct({
      id: usageMeters.id,
      vendorId: usageMeters.vendorId,
      productId: usageMeters.productId,
      mode: usageMeters.mode,
    })
    .from(usageMeters)
    .innerJoin(
      subscriptions,
      and(
        eq(subscriptions.vendorId, usageMeters.vendorId),
        eq(subscriptions.productId, usageMeters.productId),
        eq(subscriptions.mode, usageMeters.mode),
        sql`${subscriptions.meterItems} ->> ${usageMeters.id} is not null`,
      ),
    )
    .where(
      and(
        inArray(usageMeters.status, ["archiving", "archived"]),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      ),
    );
  for (const meter of meters) {
    await removeMeterItems(await withVendor(deps, meter.vendorId), meter);
  }
  return meters.length;
}
