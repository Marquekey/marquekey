import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { type UsageBillingPath, type UsageInvoiceItemKind, usageInvoiceItems, usagePeriods } from "@marquekey/db/usage";
import { defineMessage, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { formatMoney } from "@marquekey/platform/money";
import { addHours } from "@marquekey/platform/time";
import { and, asc, eq, gte, isNotNull } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import { customerName } from "../../customers/customers.service.ts";
import { licenseMailContext, managersOf, sendCustomerMailOnce } from "../../emails/emails.customer.ts";
import type { Deps } from "../../infra/context.ts";
import { failureOf } from "../../infra/errors.ts";
import { translate } from "../../infra/i18n.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import {
  itemLineQuantity,
  StripeApiError,
  type StripeClient,
  type StripeCreditNote,
  type StripeInvoice,
  type StripeSubscription,
  USAGE_CREDITED_METADATA,
  USAGE_KIND_METADATA,
  USAGE_PERIOD_METADATA,
  USAGE_UNITS_METADATA,
  withAllLines,
} from "../../infra/stripe.ts";
import { licenseEventBase } from "../../licenses/licenses.view.ts";
import { emitNotice, modeOf } from "../../notifications/notifications.service.ts";
import { connectionClient } from "../../stripe-connections/stripe-connections.service.ts";
import { hasOpenDispute } from "../../usage/usage.hold.ts";
import {
  closeWithoutCharge,
  overageAmount,
  periodUnitPrice,
  raisePrepaidQuantity,
  settleArchivingMeter,
} from "../../usage/usage.periods.ts";
import { lockedPeriod, type PeriodRow, settlePeriod } from "../../usage/usage.rollup.ts";
import { currenciesOf } from "../../usage/usage.view.ts";
import { isMeteringLicensed } from "./metering.gate.ts";
import { renewMeterItem } from "./metering.subscription.ts";

const SYSTEM = { type: "system" } as const;
const DEFAULT_CURRENCY = "usd";
const CLOCK_TOLERANCE_SECONDS = 3600;

const OVERAGE_DESCRIPTION = defineMessage("{meter}, {units} units over {allowed} included, {from} to {to}");
const ADJUSTMENT_DESCRIPTION = defineMessage("{meter}, {units} more prepaid units, {from} to {to}");

type BillingContext = NonNullable<Awaited<ReturnType<typeof billingContext>>>;

interface Line {
  kind: UsageInvoiceItemKind;
  units: number;
  amount: number;
  description: string;
}

interface Placed {
  kind: UsageInvoiceItemKind;
  units: number;
  amount: number;
  invoiceId: string;
  invoiceItemId: string | null;
  key: string;
}

interface NextPeriod {
  next: PeriodRow;
  billedQuantity: number;
}

interface Renewed extends NextPeriod {
  adjustment: { units: number; amount: number } | null;
}

type InvoiceLine = StripeInvoice["lines"]["data"][number];

const day = (at: Date) => at.toISOString().slice(0, 10);
const seconds = (at: Date) => Math.floor(at.getTime() / 1000);
const isCut = (period: Pick<PeriodRow, "months">) => !Number.isInteger(period.months);
const SUCCESSOR_STATUSES: readonly string[] = ["open", "closing"];
const VOIDABLE_STATUSES: readonly string[] = ["open", "uncollectible"];
const CHARGE_KINDS: readonly UsageInvoiceItemKind[] = ["renewal_draft", "separate_invoice", "final"];
const isChargeKind = (kind: UsageInvoiceItemKind) => CHARGE_KINDS.includes(kind);
const signedUnits = (line: Placed) => (line.kind === "adjustment_credit" ? -line.units : line.units);

const readInvoice = async (client: StripeClient, id: string) => withAllLines(client, await client.retrieveInvoice(id));

async function billingContext(deps: Deps, id: string) {
  const [row] = await deps.db
    .select({
      period: usagePeriods,
      meter: usageMeters,
      license: licenses,
      subscription: subscriptions,
      connection: stripeConnections,
    })
    .from(usagePeriods)
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .innerJoin(licenses, and(eq(licenses.vendorId, usagePeriods.vendorId), eq(licenses.id, usagePeriods.licenseId)))
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.vendorId, usagePeriods.vendorId), eq(subscriptions.id, usagePeriods.subscriptionId)),
    )
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, subscriptions.vendorId),
        eq(stripeConnections.mode, subscriptions.mode),
        eq(stripeConnections.id, subscriptions.stripeConnectionId),
      ),
    )
    .where(and(eq(usagePeriods.id, id), eq(usagePeriods.status, "billing"), isNotNull(usagePeriods.billingPath)));
  if (!row) {
    return null;
  }
  const settings = await readVendorSettings(deps.db, row.period.vendorId, [
    "metering.lateReportGraceHours",
    "metering.retryWindowHours",
    "metering.invoiceDaysUntilDue",
  ]);
  const currency = (await currenciesOf(deps.db, [row.period])).get(row.period.productId) ?? DEFAULT_CURRENCY;
  const [manager] = await deps.db.transaction((tx) => managersOf(tx, row.license));
  return {
    ...row,
    path: row.period.billingPath as UsageBillingPath,
    currency,
    locale: resolveLocale(manager?.locale ?? SOURCE_LOCALE) ?? SOURCE_LOCALE,
    graceHours: settings["metering.lateReportGraceHours"],
    retryWindowHours: settings["metering.retryWindowHours"],
    daysUntilDue: settings["metering.invoiceDaysUntilDue"],
  };
}

function meterLabel(ctx: BillingContext): string {
  return ctx.meter.labels[ctx.locale] ?? ctx.meter.labels[SOURCE_LOCALE] ?? ctx.meter.key;
}

function linesOf(ctx: BillingContext, path: UsageBillingPath, renewed: Renewed | null): Line[] {
  const { period } = ctx;
  const unitPrice = periodUnitPrice(period) ?? 0;
  const lines: Line[] = [];
  const amount = overageAmount(period.overageUnits, unitPrice);
  if (amount > 0) {
    lines.push({
      kind: path,
      units: period.overageUnits,
      amount,
      description: translate(ctx.locale, OVERAGE_DESCRIPTION, {
        meter: meterLabel(ctx),
        units: period.overageUnits,
        allowed: period.included + period.prepaidQuantity,
        from: day(period.startsAt),
        to: day(period.endsAt),
      }),
    });
  }
  const adjustment = renewed?.adjustment;
  if (renewed && adjustment && adjustment.amount > 0) {
    lines.push({
      kind: "prepaid_adjustment",
      units: adjustment.units,
      amount: adjustment.amount,
      description: translate(ctx.locale, ADJUSTMENT_DESCRIPTION, {
        meter: meterLabel(ctx),
        units: adjustment.units,
        from: day(renewed.next.startsAt),
        to: day(renewed.next.endsAt),
      }),
    });
  }
  return lines;
}

const periodLinesOf = (invoice: StripeInvoice, periodId: string) =>
  invoice.lines.data.filter((line) => line.metadata?.[USAGE_PERIOD_METADATA] === periodId);

const USAGE_KINDS: readonly string[] = ["renewal_draft", "separate_invoice", "final", "prepaid_adjustment"];

function kindOfLine(line: InvoiceLine, fallback: UsageBillingPath): UsageInvoiceItemKind {
  const kind = line.metadata?.[USAGE_KIND_METADATA] ?? "";
  return USAGE_KINDS.includes(kind) ? (kind as UsageInvoiceItemKind) : fallback;
}

function placedOf(
  ctx: BillingContext,
  invoice: StripeInvoice,
  lines: readonly Line[],
  keyOf: (kind: UsageInvoiceItemKind) => string,
): Placed[] {
  return periodLinesOf(invoice, ctx.period.id).map((line) => {
    const kind = kindOfLine(line, ctx.path);
    const expected = lines.find((entry) => isChargeKind(entry.kind) === isChargeKind(kind));
    const units = Number(line.metadata?.[USAGE_UNITS_METADATA] ?? Number.NaN);
    return {
      kind,
      units: Number.isFinite(units) ? units : (expected?.units ?? 0),
      amount: line.amount ?? expected?.amount ?? 0,
      invoiceId: invoice.id,
      invoiceItemId: line.parent?.invoice_item_details?.invoice_item ?? null,
      key: keyOf(kind),
    };
  });
}

function itemParams(ctx: BillingContext, customer: string, invoiceId: string, line: Line) {
  return {
    customer,
    invoice: invoiceId,
    currency: ctx.currency,
    amount: line.amount,
    description: line.description,
    metadata: {
      [USAGE_PERIOD_METADATA]: ctx.period.id,
      [USAGE_KIND_METADATA]: line.kind,
      [USAGE_UNITS_METADATA]: String(line.units),
    },
  };
}

async function addMissingItems(
  client: StripeClient,
  ctx: BillingContext,
  invoice: StripeInvoice,
  input: { customer: string; lines: readonly Line[]; keyOf: (line: Line) => string },
) {
  const present = new Set(periodLinesOf(invoice, ctx.period.id).map((line) => line.metadata?.[USAGE_KIND_METADATA]));
  for (const line of input.lines) {
    if (!present.has(line.kind)) {
      await client.createInvoiceItem(itemParams(ctx, input.customer, invoice.id, line), input.keyOf(line));
    }
  }
}

async function placeInRenewal(
  client: StripeClient,
  ctx: BillingContext,
  renewal: StripeInvoice,
  input: { customer: string; lines: readonly Line[] },
): Promise<Placed[] | null> {
  const id = ctx.period.id;
  const keyOf = (kind: UsageInvoiceItemKind) => `${id}:renewal:${kind}:item`;
  if (renewal.status !== "draft" || ctx.path !== "renewal_draft") {
    return periodLinesOf(renewal, id).length > 0 ? placedOf(ctx, renewal, input.lines, keyOf) : null;
  }
  try {
    await addMissingItems(client, ctx, renewal, { ...input, keyOf: (line) => keyOf(line.kind) });
  } catch (error) {
    const after = await readInvoice(client, renewal.id);
    if (after.status === "draft" || !(error instanceof StripeApiError)) {
      throw error;
    }
    return periodLinesOf(after, id).length > 0 ? placedOf(ctx, after, input.lines, keyOf) : null;
  }
  return placedOf(ctx, await readInvoice(client, renewal.id), input.lines, keyOf);
}

async function searchUsageInvoices(client: StripeClient, periodId: string) {
  const found = await client.searchInvoices(`metadata['${USAGE_PERIOD_METADATA}']:'${periodId}'`);
  return Promise.all(found.map((invoice) => withAllLines(client, invoice)));
}

async function placeSeparate(
  client: StripeClient,
  ctx: BillingContext,
  input: { customer: string; lines: readonly Line[] },
): Promise<Placed[]> {
  const id = ctx.period.id;
  const found = await searchUsageInvoices(client, id);
  const live = found.filter((invoice) => invoice.status !== "void");
  const adopted = live.find((invoice) => invoice.status !== "draft" && periodLinesOf(invoice, id).length > 0);
  if (adopted) {
    return placedOf(ctx, adopted, input.lines, (kind) => `${id}:${kind}:item:${adopted.id}`);
  }
  const empty = live.filter((invoice) => invoice.status !== "draft");
  for (const invoice of empty.filter((entry) => VOIDABLE_STATUSES.includes(entry.status ?? ""))) {
    await client.voidInvoice(invoice.id, `${id}:void:${invoice.id}`);
  }
  const generation = found.length - live.length + empty.length;
  const suffix = generation === 0 ? "" : `:${generation}`;
  const paymentMethod = ctx.subscription.defaultPaymentMethod;
  const draft =
    live.find((invoice) => invoice.status === "draft") ??
    (await client.createInvoice(
      {
        customer: input.customer,
        currency: ctx.currency,
        pending_invoice_items_behavior: "exclude",
        auto_advance: false,
        metadata: { [USAGE_PERIOD_METADATA]: id },
        ...(paymentMethod === null
          ? { collection_method: "send_invoice", days_until_due: ctx.daysUntilDue }
          : { default_payment_method: paymentMethod }),
      },
      `${id}:invoice${suffix}`,
    ));
  await addMissingItems(client, ctx, draft, { ...input, keyOf: (line) => `${id}:${line.kind}:item${suffix}` });
  const filled = await readInvoice(client, draft.id);
  const final =
    filled.status === "draft"
      ? await withAllLines(client, await client.finalizeInvoice(draft.id, `${id}:finalize${suffix}`))
      : filled;
  await client.updateInvoice(draft.id, { auto_advance: true }, `${id}:auto_advance${suffix}`);
  return placedOf(ctx, final, input.lines, (kind) => `${id}:${kind}:item${suffix}`);
}

async function followingPeriodOf(deps: Deps, period: PeriodRow): Promise<PeriodRow | null> {
  const [next] = await deps.db
    .select()
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, period.vendorId),
        eq(usagePeriods.licenseId, period.licenseId),
        eq(usagePeriods.meterId, period.meterId),
        gte(usagePeriods.startsAt, period.endsAt),
      ),
    )
    .orderBy(asc(usagePeriods.startsAt))
    .limit(1);
  return next && next.subscriptionId === period.subscriptionId ? next : null;
}

async function nextPeriodOf(deps: Deps, period: PeriodRow): Promise<PeriodRow | null> {
  const next = await followingPeriodOf(deps, period);
  return next && SUCCESSOR_STATUSES.includes(next.status) ? next : null;
}

function openingQuantity(invoices: readonly StripeInvoice[], itemId: string, start: number): number | null {
  const opening = invoices.find(
    (invoice) =>
      invoice.status !== "void" &&
      invoice.lines.data.some(
        (line) => line.period.start === start && line.parent?.subscription_item_details?.subscription_item,
      ),
  );
  return opening ? itemLineQuantity([opening], itemId, start) : null;
}

async function nextPeriodBilled(
  deps: Deps,
  client: StripeClient,
  ctx: BillingContext,
  read: { subscription: StripeSubscription; renewal: StripeInvoice | null },
): Promise<NextPeriod | null> {
  const next = await nextPeriodOf(deps, ctx.period);
  if (!next) {
    return null;
  }
  const productId = ctx.meter.stripeProductIds[ctx.connection.id];
  const item = read.subscription.items.data.find((entry) => entry.price.product.id === productId);
  if (!item) {
    return { next, billedQuantity: 0 };
  }
  const start = seconds(next.startsAt);
  if (read.renewal) {
    return { next, billedQuantity: itemLineQuantity([read.renewal], item.id, start) };
  }
  const listed = await client.listSubscriptionInvoices(read.subscription.id, start - CLOCK_TOLERANCE_SECONDS);
  const invoices = await Promise.all(listed.map((invoice) => withAllLines(client, invoice)));
  const billedQuantity = openingQuantity(invoices, item.id, start);
  if (billedQuantity === null && isCut(ctx.period)) {
    return { next, billedQuantity: next.prepaidQuantity };
  }
  if (billedQuantity === null) {
    throw new Error("The invoice that opens the next period is not in Stripe yet.");
  }
  return { next, billedQuantity };
}

async function renewItem(
  deps: Deps,
  client: StripeClient,
  ctx: BillingContext,
  read: { subscription: StripeSubscription; renewal: StripeInvoice | null },
): Promise<Renewed | null> {
  const { meter, subscription, connection } = ctx;
  if (ctx.path === "final" || read.subscription.status === "canceled") {
    return null;
  }
  const itemId = subscription.meterItems[meter.id];
  if (meter.status !== "active") {
    if (itemId !== undefined) {
      await client.deleteSubscriptionItem(itemId, { proration_behavior: "none" }, `${meter.id}:${itemId}:remove`);
    }
    return null;
  }
  const billed = await nextPeriodBilled(deps, client, ctx, read);
  if (!billed) {
    return null;
  }
  const renewed = await renewMeterItem(deps, {
    client,
    connectionId: connection.id,
    currency: ctx.currency,
    subscription: read.subscription,
    meter,
    closing: ctx.period,
    next: billed.next,
    billedQuantity: billed.billedQuantity,
  });
  return { ...billed, adjustment: renewed.adjustment };
}

async function switchToSeparate(deps: Deps, ctx: BillingContext): Promise<BillingContext> {
  await deps.db
    .update(usagePeriods)
    .set({ billingPath: "separate_invoice" })
    .where(
      and(
        eq(usagePeriods.vendorId, ctx.period.vendorId),
        eq(usagePeriods.id, ctx.period.id),
        eq(usagePeriods.status, "billing"),
      ),
    );
  return { ...ctx, path: "separate_invoice", period: { ...ctx.period, billingPath: "separate_invoice" } };
}

function unitsToCredit(adjusted: number, following: PeriodRow | null): number {
  if (!following || SUCCESSOR_STATUSES.includes(following.status)) {
    return adjusted;
  }
  return following.status === "skipped" ? 0 : Math.min(adjusted, following.overageUnits);
}

const lineUnits = (line: InvoiceLine) => Number(line.metadata?.[USAGE_UNITS_METADATA] ?? 0);
const shrunkUnits = (line: InvoiceLine) => Number(line.metadata?.[USAGE_CREDITED_METADATA] ?? 0);
const adjustmentLinesOf = (invoice: StripeInvoice, periodId: string) =>
  periodLinesOf(invoice, periodId).filter((line) => kindOfLine(line, "final") === "prepaid_adjustment");
const sumOf = <T>(entries: readonly T[], value: (entry: T) => number) =>
  entries.reduce((sum, entry) => sum + value(entry), 0);

async function creditAdjustments(
  deps: Deps,
  client: StripeClient,
  ctx: BillingContext,
  placed: readonly Placed[],
): Promise<Placed[]> {
  const invoiceIds = new Set(placed.filter((line) => line.kind === "prepaid_adjustment").map((line) => line.invoiceId));
  if (invoiceIds.size === 0) {
    return [...placed];
  }
  const invoices = (await Promise.all([...invoiceIds].map((id) => readInvoice(client, id)))).filter(
    (invoice) => invoice.status !== "void",
  );
  const lines = invoices.flatMap((invoice) => adjustmentLinesOf(invoice, ctx.period.id));
  const shrunk = sumOf(lines, shrunkUnits);
  const adjusted = sumOf(lines, lineUnits) + shrunk;
  let left = Math.max(0, unitsToCredit(adjusted, await followingPeriodOf(deps, ctx.period)) - shrunk);
  let result = [...placed];
  for (const invoice of invoices) {
    const credited = await creditInvoice(client, ctx, invoice, left);
    left -= credited.units;
    result = credited.apply(result);
  }
  return result;
}

interface Credited {
  units: number;
  apply: (placed: Placed[]) => Placed[];
}

const NOTHING_CREDITED: Credited = { units: 0, apply: (placed) => placed };

async function creditInvoice(
  client: StripeClient,
  ctx: BillingContext,
  invoice: StripeInvoice,
  units: number,
): Promise<Credited> {
  const id = ctx.period.id;
  const lines = adjustmentLinesOf(invoice, id);
  if (lines.length === 0) {
    return NOTHING_CREDITED;
  }
  if (invoice.status === "draft") {
    return shrinkDraftAdjustments(client, ctx, lines, units);
  }
  const key = `${id}:adjustment_credit:${invoice.id}`;
  const notes = await client.listCreditNotes(invoice.id);
  const issued = notes.find(
    (note) => note.metadata[USAGE_PERIOD_METADATA] === id && note.metadata[USAGE_KIND_METADATA] === "adjustment_credit",
  );
  if (issued?.status === "void") {
    return NOTHING_CREDITED;
  }
  const note = issued ?? (await issueAdjustmentCredit(client, id, invoice, { key, lines, units, notes }));
  if (!note) {
    return NOTHING_CREDITED;
  }
  const noteUnits = Number(note.metadata[USAGE_UNITS_METADATA] ?? 0);
  const row: Placed = {
    kind: "adjustment_credit",
    units: noteUnits,
    amount: -note.amount,
    invoiceId: invoice.id,
    invoiceItemId: null,
    key,
  };
  return { units: noteUnits, apply: (placed) => [...placed, row] };
}

function creditedLines(lines: readonly InvoiceLine[], units: number, creditable: (line: InvoiceLine) => number) {
  let left = units;
  return lines.flatMap((line) => {
    const total = lineUnits(line);
    const amount = line.amount ?? 0;
    const taken = Math.min(left, total);
    if (taken <= 0 || total <= 0 || amount <= 0) {
      return [];
    }
    const wanted = Math.round((amount * taken) / total);
    const capped = Math.min(wanted, Math.max(0, creditable(line)));
    const credited = capped === wanted ? taken : Math.floor((capped * total) / amount);
    left -= credited;
    return [{ line, units: credited, amount: credited === taken ? wanted : Math.round((amount * credited) / total) }];
  });
}

function creditedOnLines(notes: readonly StripeCreditNote[]) {
  const credited = new Map<string, number>();
  for (const note of notes.filter((entry) => entry.status !== "void")) {
    for (const line of note.lines.data) {
      if (line.invoice_line_item) {
        credited.set(line.invoice_line_item, (credited.get(line.invoice_line_item) ?? 0) + line.amount);
      }
    }
  }
  return credited;
}

async function issueAdjustmentCredit(
  client: StripeClient,
  periodId: string,
  invoice: StripeInvoice,
  input: { key: string; lines: readonly InvoiceLine[]; units: number; notes: readonly StripeCreditNote[] },
) {
  const already = creditedOnLines(input.notes);
  const creditable = (line: InvoiceLine) => (line.amount ?? 0) - (already.get(line.id ?? "") ?? 0);
  const credited = creditedLines(input.lines, input.units, creditable).filter((entry) => entry.amount > 0);
  const amount = credited.reduce((sum, entry) => sum + entry.amount, 0);
  if (amount <= 0) {
    return null;
  }
  const isUnpaid = invoice.status === "open" || invoice.status === "uncollectible";
  const remaining = isUnpaid ? (invoice.amount_remaining ?? invoice.amount_due) : 0;
  const postPayment = amount - Math.min(amount, remaining);
  return client.createCreditNote(
    {
      invoice: invoice.id,
      lines: credited.map((entry) => ({
        type: "invoice_line_item",
        invoice_line_item: entry.line.id,
        amount: entry.amount,
      })),
      reason: "duplicate",
      metadata: {
        [USAGE_PERIOD_METADATA]: periodId,
        [USAGE_KIND_METADATA]: "adjustment_credit",
        [USAGE_UNITS_METADATA]: String(credited.reduce((sum, entry) => sum + entry.units, 0)),
      },
      ...(postPayment > 0 ? { credit_amount: postPayment } : {}),
    },
    input.key,
  );
}

async function shrinkDraftAdjustments(
  client: StripeClient,
  ctx: BillingContext,
  lines: readonly InvoiceLine[],
  units: number,
): Promise<Credited> {
  const shrunk = new Map<string, { units: number; amount: number }>();
  let total = 0;
  for (const entry of creditedLines(lines, units, (line) => line.amount ?? 0)) {
    const itemId = entry.line.parent?.invoice_item_details?.invoice_item;
    if (!itemId || entry.units <= 0) {
      continue;
    }
    const left = { units: lineUnits(entry.line) - entry.units, amount: (entry.line.amount ?? 0) - entry.amount };
    const credited = shrunkUnits(entry.line) + entry.units;
    await client.updateInvoiceItem(
      itemId,
      {
        amount: left.amount,
        metadata: { [USAGE_UNITS_METADATA]: String(left.units), [USAGE_CREDITED_METADATA]: String(credited) },
      },
      `${ctx.period.id}:adjustment_credit:${itemId}:${credited}`,
    );
    shrunk.set(itemId, left);
    total += entry.units;
  }
  return {
    units: total,
    apply: (placed) =>
      placed.map((line) => {
        const left = line.invoiceItemId === null ? undefined : shrunk.get(line.invoiceItemId);
        return left ? { ...line, ...left } : line;
      }),
  };
}

async function settle(
  deps: Deps,
  client: StripeClient,
  ctx: BillingContext,
  placed: readonly Placed[],
  billed: NextPeriod | null,
): Promise<"invoiced" | null> {
  const lines = billed ? placed : await creditAdjustments(deps, client, ctx, placed);
  return (await finish(deps, ctx, lines, billed)) ? "invoiced" : null;
}

async function finish(deps: Deps, ctx: BillingContext, placed: readonly Placed[], billed: NextPeriod | null) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const where = and(eq(usagePeriods.vendorId, ctx.period.vendorId), eq(usagePeriods.id, ctx.period.id));
    const charged = placed.find((line) => isChargeKind(line.kind))?.kind as UsageBillingPath | undefined;
    const [closed] = await tx
      .update(usagePeriods)
      .set({ status: "invoiced", billingPath: charged ?? ctx.path, closedAt: now })
      .where(and(where, eq(usagePeriods.status, "billing")))
      .returning();
    if (!closed) {
      return false;
    }
    for (const line of placed) {
      await tx.insert(usageInvoiceItems).values({
        id: newId("uii_", now),
        vendorId: closed.vendorId,
        productId: closed.productId,
        mode: closed.mode,
        usagePeriodId: closed.id,
        stripeConnectionId: ctx.connection.id,
        stripeInvoiceId: line.invoiceId,
        stripeInvoiceItemId: line.invoiceItemId,
        amount: line.amount,
        currency: ctx.currency,
        units: line.units,
        kind: line.kind,
        idempotencyKey: line.key,
        createdAt: now,
      });
    }
    if (billed) {
      const adjusted = placed.filter((line) => line.kind === "prepaid_adjustment");
      await raiseNextPrepaid(tx, billed.next, billed.billedQuantity + adjusted.reduce((sum, l) => sum + l.units, 0));
    }
    await report(tx, deps, { ...ctx, path: closed.billingPath ?? ctx.path, period: closed }, placed, now);
    await settleArchivingMeter(tx, ctx.meter, now);
    return true;
  });
}

async function raiseNextPrepaid(tx: Tx, period: PeriodRow, quantity: number) {
  const [next] = await tx
    .select()
    .from(usagePeriods)
    .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
    .for("update");
  if (!next || !SUCCESSOR_STATUSES.includes(next.status)) {
    throw new Error("The next period started billing before its prepaid quantity was kept.");
  }
  await raisePrepaidQuantity(tx, next, quantity);
}

async function report(tx: Tx, deps: Deps, ctx: BillingContext, placed: readonly Placed[], now: Date) {
  const { period, license } = ctx;
  const base = licenseEventBase(license, now);
  await recordEvent(tx, SYSTEM, {
    action: "usage.period_closed",
    ...base,
    data: {
      periodId: period.id,
      meterId: period.meterId,
      status: "invoiced",
      observedMax: period.observedMax,
      overageUnits: period.overageUnits,
      estimated: period.estimated,
    },
  });
  const [first] = placed;
  if (!first) {
    return;
  }
  const amount = placed.reduce((sum, line) => sum + line.amount, 0);
  await recordEvent(tx, SYSTEM, {
    action: "usage.invoiced",
    ...base,
    data: {
      periodId: period.id,
      meterId: period.meterId,
      billingPath: ctx.path,
      stripeInvoiceId: first.invoiceId,
      amount,
      currency: ctx.currency,
      units: placed.reduce((sum, line) => sum + signedUnits(line), 0),
    },
  });
  const context = await licenseMailContext(tx, deps, license);
  if (!context || amount <= 0) {
    return;
  }
  await sendCustomerMailOnce(tx, deps, context, period.id, {
    key: "usage_invoiced",
    recipients: await managersOf(tx, license),
    values: (contact) => ({
      "usage.amount": formatMoney(amount, ctx.currency, contact.locale),
      "period.endsAt": day(period.endsAt),
      "portal.url": context.portalUrl,
    }),
  });
}

function isConnectionLost(error: unknown): boolean {
  return error instanceof StripeApiError && (error.status === 401 || error.status === 403);
}

async function markFailed(
  deps: Deps,
  ctx: BillingContext,
  reason: "stripe_connection" | "stripe_error",
  message: string,
) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [failed] = await tx
      .update(usagePeriods)
      .set({ status: "failed", closedAt: now })
      .where(
        and(
          eq(usagePeriods.vendorId, ctx.period.vendorId),
          eq(usagePeriods.id, ctx.period.id),
          eq(usagePeriods.status, "billing"),
        ),
      )
      .returning();
    if (!failed) {
      return;
    }
    const { license, meter } = ctx;
    await recordEvent(tx, SYSTEM, {
      action: "usage.invoice_failed",
      ...licenseEventBase(license, now),
      data: { periodId: failed.id, meterId: meter.id, billingPath: ctx.path, reason, message },
    });
    const name = await customerName(tx, {
      vendorId: license.vendorId,
      mode: license.mode,
      customerId: license.customerId,
    });
    await emitNotice(tx, {
      type: "usage.invoice_failed",
      vendorId: license.vendorId,
      resellerId: license.resellerId,
      mode: modeOf(license.mode),
      subject: { type: "license", ref: license.id, name: name ?? license.id },
      data: { licenseId: license.id, periodId: failed.id, meterKey: meter.key, reason, message },
      dedupeKey: `usage.invoice_failed:${failed.id}:${now.toISOString()}`,
      at: now,
    });
  });
}

async function failOrWait(deps: Deps, ctx: BillingContext, error: unknown): Promise<"failed" | "retry"> {
  const failure = failureOf(error);
  deps.log("metering.close_failed", { periodId: ctx.period.id, billingPath: ctx.path, ...failure });
  const message = error instanceof Error ? error.message : "Stripe failed.";
  if (isConnectionLost(error)) {
    await markFailed(deps, ctx, "stripe_connection", message);
    return "failed";
  }
  const deadline = addHours(ctx.period.endsAt, ctx.graceHours + ctx.retryWindowHours);
  if (deps.now() < deadline) {
    return "retry";
  }
  await markFailed(deps, ctx, "stripe_error", message);
  return "failed";
}

function missingFrom(ctx: BillingContext, placed: readonly Placed[], renewed: Renewed | null): Line[] {
  return linesOf(ctx, "separate_invoice", renewed).filter(
    (line) => !placed.some((entry) => isChargeKind(entry.kind) === isChargeKind(line.kind)),
  );
}

async function charge(deps: Deps, start: BillingContext): Promise<"invoiced" | null> {
  const client = await connectionClient(deps, start.connection);
  const subscription = await client.retrieveSubscription(start.subscription.stripeSubscriptionId);
  const renewalId = start.period.renewalInvoiceId;
  const renewal = renewalId === null ? null : await readInvoice(client, renewalId);
  const renewed = await renewItem(deps, client, start, { subscription, renewal });
  const customer = subscription.customer;
  let ctx = start;
  if (renewal && renewal.status !== "void") {
    const inRenewal = await placeInRenewal(client, ctx, renewal, { customer, lines: linesOf(ctx, ctx.path, renewed) });
    if (inRenewal) {
      const missing = missingFrom(ctx, inRenewal, renewed);
      const apart =
        missing.length === 0
          ? []
          : await placeSeparate(client, { ...ctx, path: "separate_invoice" }, { customer, lines: missing });
      return settle(deps, client, ctx, [...inRenewal, ...apart], renewed);
    }
  }
  if (ctx.path === "renewal_draft") {
    ctx = await switchToSeparate(deps, ctx);
  }
  const lines = linesOf(ctx, ctx.path, renewed);
  const placed = lines.length === 0 ? [] : await placeSeparate(client, ctx, { customer, lines });
  return settle(deps, client, ctx, placed, renewed);
}

async function adoptPlaced(deps: Deps, ctx: BillingContext): Promise<"invoiced" | null> {
  const client = await connectionClient(deps, ctx.connection);
  const id = ctx.period.id;
  const renewal = ctx.period.renewalInvoiceId === null ? null : await readInvoice(client, ctx.period.renewalInvoiceId);
  const inRenewal =
    renewal === null || renewal.status === "void"
      ? []
      : placedOf(ctx, renewal, [], (kind) => `${id}:renewal:${kind}:item`);
  const adopted = (await searchUsageInvoices(client, id)).find(
    (invoice) => invoice.status !== "void" && invoice.status !== "draft" && periodLinesOf(invoice, id).length > 0,
  );
  const apart = adopted ? placedOf(ctx, adopted, [], (kind) => `${id}:${kind}:item:${adopted.id}`) : [];
  const placed = [...inRenewal, ...apart];
  if (placed.length === 0) {
    return null;
  }
  const subscription = await client.retrieveSubscription(ctx.subscription.stripeSubscriptionId);
  const billed = placed.some((line) => line.kind === "prepaid_adjustment")
    ? await nextPeriodBilled(deps, client, ctx, { subscription, renewal })
    : null;
  return settle(deps, client, ctx, placed, billed);
}

async function exportUnlicensed(
  deps: Deps,
  ctx: BillingContext,
): Promise<"invoiced" | "exported" | "failed" | "retry"> {
  if (ctx.connection.status !== "active") {
    await markFailed(deps, ctx, "stripe_connection", "The Stripe connection of this mode is not active.");
    return "failed";
  }
  try {
    if ((await adoptPlaced(deps, ctx)) === "invoiced") {
      return "invoiced";
    }
  } catch (error) {
    return failOrWait(deps, ctx, error);
  }
  await deps.db.transaction((tx) => closeWithoutCharge(tx, ctx, { status: "exported", reason: null, now: deps.now() }));
  return "exported";
}

export async function billPeriod(deps: Deps, id: string): Promise<"invoiced" | "exported" | "failed" | "retry" | null> {
  const ctx = await billingContext(deps, id);
  if (!ctx) {
    return null;
  }
  if (ctx.connection.status === "disconnected") {
    await deps.db.transaction((tx) =>
      closeWithoutCharge(tx, ctx, { status: "exported", reason: null, now: deps.now() }),
    );
    return "exported";
  }
  if (!(await isMeteringLicensed(deps, ctx.period.vendorId))) {
    return exportUnlicensed(deps, ctx);
  }
  if (ctx.connection.status !== "active") {
    await markFailed(deps, ctx, "stripe_connection", "The Stripe connection of this mode is not active.");
    return "failed";
  }
  try {
    return await charge(deps, ctx);
  } catch (error) {
    return failOrWait(deps, ctx, error);
  }
}

export async function claimPeriod(tx: Tx, id: string, path: UsageBillingPath): Promise<boolean> {
  const claimed = await tx
    .update(usagePeriods)
    .set({ status: "billing", billingPath: path })
    .where(and(eq(usagePeriods.id, id), eq(usagePeriods.status, "closing")))
    .returning({ id: usagePeriods.id });
  return claimed.length > 0;
}

export async function closeRenewalPeriods(deps: Deps, vendorId: string, ids: readonly string[]) {
  const grace = (await readVendorSettings(deps.db, vendorId, ["metering.lateReportGraceHours"]))[
    "metering.lateReportGraceHours"
  ];
  if (grace > 0 || !(await isMeteringLicensed(deps, vendorId))) {
    return;
  }
  for (const id of ids) {
    try {
      const isClaimed = await deps.db.transaction(async (tx) => {
        const row = await lockedPeriod(tx, id, "closing");
        if (!row || row.period.vendorId !== vendorId) {
          return false;
        }
        const period = await settlePeriod(tx, row, grace, deps.now());
        const isRenewalDraft =
          period.unitAmount !== null && period.renewalInvoiceId !== null && !hasOpenDispute(period);
        return isRenewalDraft && claimPeriod(tx, id, "renewal_draft");
      });
      if (isClaimed) {
        await billPeriod(deps, id);
      }
    } catch (error) {
      deps.log("metering.renewal_close_failed", { vendorId, periodId: id, ...failureOf(error) });
    }
  }
}

export async function billClaimedPeriods(deps: Deps, vendorId: string): Promise<number> {
  const claimed = await deps.db
    .select({ id: usagePeriods.id })
    .from(usagePeriods)
    .where(and(eq(usagePeriods.vendorId, vendorId), eq(usagePeriods.status, "billing")))
    .orderBy(usagePeriods.endsAt, usagePeriods.id);
  let invoiced = 0;
  for (const { id } of claimed) {
    try {
      invoiced += (await billPeriod(deps, id)) === "invoiced" ? 1 : 0;
    } catch (error) {
      deps.log("metering.close_failed", { vendorId, periodId: id, ...failureOf(error) });
    }
  }
  return invoiced;
}
