import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { and, eq } from "drizzle-orm";
import type { Tx } from "../infra/context.ts";
import {
  afterPosition,
  type Keyset,
  orderOf,
  type Page,
  type PageRequest,
  pageWindow,
  toPage,
} from "../infra/pagination.ts";

export const SUPPORT_RESOURCES = [
  "products",
  "plans",
  "licenses",
  "activations",
  "events",
  "webhook-deliveries",
] as const;
export type SupportResource = (typeof SUPPORT_RESOURCES)[number];

type Row = Record<string, unknown>;

const iso = (value: Date | null) => value?.toISOString() ?? null;

export async function readSupportResource(
  tx: Tx,
  vendorId: string,
  resource: SupportResource,
  request: PageRequest,
): Promise<Page<Row>> {
  switch (resource) {
    case "products": {
      const window = await pageWindow(tx, request, "prod_");
      const order: Keyset = { sort: products.createdAt, id: products.id, direction: "desc" };
      const rows = await tx
        .select({
          id: products.id,
          slug: products.slug,
          name: products.name,
          saleMode: products.saleMode,
          archivedAt: products.archivedAt,
          createdAt: products.createdAt,
        })
        .from(products)
        .where(and(eq(products.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.createdAt, id: row.id }),
        (row) => ({ ...row, archivedAt: iso(row.archivedAt), createdAt: iso(row.createdAt) }),
      );
    }
    case "plans": {
      const window = await pageWindow(tx, request, "plan_");
      const order: Keyset = { sort: plans.createdAt, id: plans.id, direction: "desc" };
      const rows = await tx
        .select({
          id: plans.id,
          productId: plans.productId,
          mode: plans.mode,
          slug: plans.slug,
          name: plans.name,
          kind: plans.kind,
          licensingModel: plans.licensingModel,
          maxActivations: plans.maxActivations,
          sellable: plans.sellable,
          archivedAt: plans.archivedAt,
          createdAt: plans.createdAt,
        })
        .from(plans)
        .where(and(eq(plans.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.createdAt, id: row.id }),
        (row) => ({ ...row, archivedAt: iso(row.archivedAt), createdAt: iso(row.createdAt) }),
      );
    }
    case "licenses": {
      const window = await pageWindow(tx, request, "lic_");
      const order: Keyset = { sort: licenses.createdAt, id: licenses.id, direction: "desc" };
      const rows = await tx
        .select({
          id: licenses.id,
          productId: licenses.productId,
          mode: licenses.mode,
          customerId: licenses.customerId,
          planId: licenses.planId,
          status: licenses.status,
          term: licenses.term,
          contractEndsAt: licenses.contractEndsAt,
          paidThroughAt: licenses.paidThroughAt,
          createdAt: licenses.createdAt,
        })
        .from(licenses)
        .where(and(eq(licenses.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.createdAt, id: row.id }),
        (row) => ({
          ...row,
          contractEndsAt: iso(row.contractEndsAt),
          paidThroughAt: iso(row.paidThroughAt),
          createdAt: iso(row.createdAt),
        }),
      );
    }
    case "activations": {
      const window = await pageWindow(tx, request, "act_");
      const order: Keyset = { sort: activations.firstSeenAt, id: activations.id, direction: "desc" };
      const rows = await tx
        .select({
          id: activations.id,
          productId: activations.productId,
          mode: activations.mode,
          licenseId: activations.licenseId,
          hostname: activations.hostname,
          version: activations.version,
          status: activations.status,
          isOffline: activations.isOffline,
          firstSeenAt: activations.firstSeenAt,
          lastSeenAt: activations.lastSeenAt,
          deactivatedAt: activations.deactivatedAt,
        })
        .from(activations)
        .where(and(eq(activations.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.firstSeenAt, id: row.id }),
        (row) => ({
          ...row,
          firstSeenAt: iso(row.firstSeenAt),
          lastSeenAt: iso(row.lastSeenAt),
          deactivatedAt: iso(row.deactivatedAt),
        }),
      );
    }
    case "events": {
      const window = await pageWindow(tx, request, "evt_");
      const order: Keyset = { sort: events.at, id: events.id, direction: "desc" };
      const rows = await tx
        .select({
          id: events.id,
          at: events.at,
          action: events.action,
          actorType: events.actorType,
          productId: events.productId,
          mode: events.mode,
          licenseId: events.licenseId,
          customerId: events.customerId,
        })
        .from(events)
        .where(and(eq(events.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.at, id: row.id }),
        (row) => ({ ...row, at: iso(row.at) }),
      );
    }
    case "webhook-deliveries": {
      const window = await pageWindow(tx, request, "whd_");
      const order: Keyset = { sort: webhookDeliveries.createdAt, id: webhookDeliveries.id, direction: "desc" };
      const rows = await tx
        .select({
          id: webhookDeliveries.id,
          mode: webhookDeliveries.mode,
          webhookId: webhookDeliveries.webhookId,
          eventId: webhookDeliveries.eventId,
          status: webhookDeliveries.status,
          attempts: webhookDeliveries.attempts,
          lastResponseCode: webhookDeliveries.lastResponseCode,
          deliveredAt: webhookDeliveries.deliveredAt,
          createdAt: webhookDeliveries.createdAt,
        })
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.vendorId, vendorId), afterPosition(window, order)))
        .orderBy(...orderOf(order))
        .limit(window.limit + 1);
      return toPage(
        rows,
        window,
        (row) => ({ key: row.createdAt, id: row.id }),
        (row) => ({ ...row, deliveredAt: iso(row.deliveredAt), createdAt: iso(row.createdAt) }),
      );
    }
  }
}
