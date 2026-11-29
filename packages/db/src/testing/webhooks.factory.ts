import { drizzle } from "drizzle-orm/postgres-js";
import { webhookDeliveries, webhooks } from "../webhooks/webhooks.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type WebhookRow = typeof webhooks.$inferInsert;

export const makeWebhook = defineFactory<WebhookRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "wh_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    resellerProductId: ctx.tenant.resellerId ? ctx.tenant.productId : null,
    productIds: ctx.tenant.resellerId ? [ctx.tenant.productId] : null,
    url: "https://hooks.example.test/marquekey",
    secretEnc: fixtureSealed(ctx.random),
    events: ["license.created"],
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(webhooks).values(row);
  },
});

export type WebhookDeliveryRow = typeof webhookDeliveries.$inferInsert;

export const makeWebhookDelivery = defineFactory<
  WebhookDeliveryRow,
  { webhook: Pick<WebhookRow, "id"> | null; event: { id: string; at: Date } } & Partial<WebhookDeliveryRow>
>({
  build: (ctx, { webhook, event, ...overrides }) => ({
    id: fixtureId(ctx.random, "whd_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    webhookId: webhook?.id ?? null,
    eventId: event.id,
    eventAt: event.at,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(webhookDeliveries).values(row);
  },
});
