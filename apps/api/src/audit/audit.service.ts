import { activations } from "@marquekey/db/activations";
import { customers } from "@marquekey/db/customers";
import { ACTORS_WITH_IP, events } from "@marquekey/db/events";
import { licenseDocuments, licenses } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { orders } from "@marquekey/db/orders";
import { subscriptions } from "@marquekey/db/subscriptions";
import { vendors } from "@marquekey/db/vendors";
import { EVENTS } from "@marquekey/platform/events";
import { newId } from "@marquekey/platform/ids";
import { and, desc, eq, gte, ne, type SQL, sql } from "drizzle-orm";
import type { Actor, Principal, Tx } from "../infra/context.ts";
import { currentRequestId, currentRequestIpTruncated } from "../infra/request-context.ts";

export type EventAction = keyof typeof EVENTS;

export interface RecordedEvent {
  action: EventAction;
  vendorId: string;
  at: Date;
  productId?: string | null;
  mode?: string | null;
  licenseId?: string | null;
  customerId?: string | null;
  resellerId?: string | null;
  data?: Record<string, unknown>;
}

async function licenseIssuerOf(tx: Tx, event: RecordedEvent) {
  if (!event.action.startsWith("license.") || !event.licenseId) {
    return {};
  }
  const [document] =
    event.productId && event.mode
      ? await tx
          .select({ kid: licenseDocuments.kid })
          .from(licenseDocuments)
          .where(
            and(
              eq(licenseDocuments.vendorId, event.vendorId),
              eq(licenseDocuments.productId, event.productId),
              eq(licenseDocuments.mode, event.mode),
              eq(licenseDocuments.licenseId, event.licenseId),
            ),
          )
          .orderBy(desc(licenseDocuments.iat), desc(licenseDocuments.jti))
          .limit(1)
      : [];
  return { resellerId: event.resellerId ?? null, issuerKid: document?.kid ?? null };
}

function dataRef(event: RecordedEvent, key: string): string | null {
  const value = event.data?.[key];
  return typeof value === "string" ? value : null;
}

function subjectQueries(tx: Tx, event: RecordedEvent): (() => Promise<{ resellerId: string | null }[]>)[] {
  const { vendorId, licenseId, customerId } = event;
  const activationId = dataRef(event, "activationId");
  const orderId = dataRef(event, "orderId");
  const subscriptionId = dataRef(event, "subscriptionId");
  const of = (table: typeof licenses | typeof customers | typeof orders, where: SQL | undefined) => () =>
    tx.select({ resellerId: table.resellerId }).from(table).where(where).limit(1);
  return [
    licenseId ? of(licenses, and(eq(licenses.vendorId, vendorId), eq(licenses.id, licenseId))) : null,
    activationId
      ? () =>
          tx
            .select({ resellerId: licenses.resellerId })
            .from(activations)
            .innerJoin(
              licenses,
              and(eq(licenses.vendorId, activations.vendorId), eq(licenses.id, activations.licenseId)),
            )
            .where(and(eq(activations.vendorId, vendorId), eq(activations.id, activationId)))
            .limit(1)
      : null,
    orderId ? of(orders, and(eq(orders.vendorId, vendorId), eq(orders.id, orderId))) : null,
    subscriptionId
      ? () =>
          tx
            .select({ resellerId: subscriptions.resellerId })
            .from(subscriptions)
            .where(
              and(
                eq(subscriptions.vendorId, vendorId),
                eq(subscriptions.id, subscriptionId),
                ne(subscriptions.kind, "reseller"),
              ),
            )
            .limit(1)
      : null,
    customerId ? of(customers, and(eq(customers.vendorId, vendorId), eq(customers.id, customerId))) : null,
  ].filter((query) => query !== null);
}

async function resellerOf(tx: Tx, event: RecordedEvent): Promise<string | null> {
  if (event.resellerId !== undefined) {
    return event.resellerId;
  }
  for (const query of subjectQueries(tx, event)) {
    const [found] = await query();
    if (found) {
      return found.resellerId;
    }
  }
  return null;
}

export async function recordEvent(tx: Tx, actor: Actor, given: RecordedEvent) {
  const event = { ...given, resellerId: await resellerOf(tx, given) };
  const data = {
    ...(EVENTS[event.action].dataSchema.parse(event.data ?? {}) as Record<string, unknown>),
    ...(await licenseIssuerOf(tx, event)),
  };
  const id = newId("evt_", event.at);
  await tx.insert(events).values({
    id,
    vendorId: event.vendorId,
    productId: event.productId ?? null,
    mode: event.mode ?? null,
    at: event.at,
    actorType: actor.type,
    actorId: actor.type === "system" ? null : actor.id,
    action: event.action,
    licenseId: event.licenseId ?? null,
    customerId: event.customerId ?? null,
    resellerId: event.resellerId,
    requestId: currentRequestId(),
    ipTruncated: ACTORS_WITH_IP.includes(actor.type) ? currentRequestIpTruncated() : null,
    data,
  });
  return id;
}

export async function hasEvent(
  tx: Tx,
  query: { vendorId: string; action: EventAction; since?: Date; data: Record<string, string | number | boolean> },
): Promise<boolean> {
  const [found] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.vendorId, query.vendorId),
        eq(events.action, query.action),
        query.since === undefined ? undefined : gte(events.at, query.since),
        ...Object.entries(query.data).map(([key, value]) => sql`${events.data}->>${key} = ${String(value)}`),
      ),
    )
    .limit(1);
  return found !== undefined;
}

export async function recordUserEvent(
  tx: Tx,
  userId: string,
  action: EventAction,
  at: Date,
  data: Record<string, unknown> = {},
) {
  const vendors = await tx
    .select({ vendorId: memberships.vendorId })
    .from(memberships)
    .where(eq(memberships.userId, userId));
  for (const { vendorId } of vendors) {
    await recordEvent(tx, { type: "user", id: userId }, { action, vendorId, at, data });
  }
}

export async function recordInstanceEvent(
  tx: Tx,
  actor: Actor,
  action: EventAction,
  at: Date,
  data: Record<string, unknown> = {},
) {
  if (actor.type === "user") {
    await recordUserEvent(tx, actor.id, action, at, data);
    return;
  }
  const rows = await tx.select({ id: vendors.id }).from(vendors);
  for (const { id } of rows) {
    await recordEvent(tx, actor, { action, vendorId: id, at, data });
  }
}

export function principalActor(principal: Principal): Actor {
  return principal.apiKey ? { type: "api_key", id: principal.apiKey.id } : { type: "user", id: principal.userId };
}

export function recordForPrincipal(tx: Tx, principal: Principal, event: RecordedEvent) {
  return recordEvent(tx, principalActor(principal), { resellerId: principal.resellerId, ...event });
}
