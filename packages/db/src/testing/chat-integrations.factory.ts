import { drizzle } from "drizzle-orm/postgres-js";
import { chatIntegrations, chatMessages } from "../chat-integrations/chat-integrations.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type ChatIntegrationRow = typeof chatIntegrations.$inferInsert;

export const makeChatIntegration = defineFactory<ChatIntegrationRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "chi_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      mode: ctx.tenant.mode,
      provider: "slack",
      name: `Chat ${id}`,
      urlEnc: fixtureSealed(ctx.random),
      urlHost: "hooks.slack.com",
      eventTypes: ["sales.contact_received"],
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(chatIntegrations).values(row);
  },
});

export type ChatMessageRow = typeof chatMessages.$inferInsert;

export const makeChatMessage = defineFactory<
  ChatMessageRow,
  { integration: Pick<ChatIntegrationRow, "id">; event: { id: string } } & Partial<ChatMessageRow>
>({
  build: (ctx, { integration, event, ...overrides }) => ({
    id: fixtureId(ctx.random, "chm_"),
    vendorId: ctx.tenant.vendorId,
    chatIntegrationId: integration.id,
    notificationEventId: event.id,
    nextAttemptAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(chatMessages).values(row);
  },
});
