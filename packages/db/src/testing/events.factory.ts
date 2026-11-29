import { drizzle } from "drizzle-orm/postgres-js";
import { events } from "../events/events.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type EventRow = typeof events.$inferInsert;

const FIXTURE_EVENT_AT = new Date("2026-01-01T00:00:00Z");

export const makeEvent = defineFactory<EventRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "evt_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    at: FIXTURE_EVENT_AT,
    actorType: "system",
    action: "license.created",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(events).values(row);
  },
});
