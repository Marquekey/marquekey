import { drizzle } from "drizzle-orm/postgres-js";
import { devListenSecrets, devListenSessions } from "../dev-listen/dev-listen.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type ListenSessionRow = typeof devListenSessions.$inferInsert;

export const makeListenSession = defineFactory<
  ListenSessionRow,
  { apiKey: { id: string } } & Partial<ListenSessionRow>
>({
  build: (ctx, { apiKey, ...overrides }) => {
    const now = new Date();
    return {
      id: fixtureId(ctx.random, "lst_"),
      vendorId: ctx.tenant.vendorId,
      mode: ctx.tenant.mode,
      resellerId: ctx.tenant.resellerId,
      resellerProductId: ctx.tenant.resellerId ? ctx.tenant.productId : null,
      productIds: ctx.tenant.resellerId ? [ctx.tenant.productId] : null,
      apiKeyId: apiKey.id,
      events: ["license.created"],
      connectedAt: now,
      lastSeenAt: now,
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(devListenSessions).values(row);
  },
});

export type ListenSecretRow = typeof devListenSecrets.$inferInsert;

export const makeListenSecret = defineFactory<ListenSecretRow, { apiKey: { id: string } } & Partial<ListenSecretRow>>({
  build: (ctx, { apiKey, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    credentialKind: "api_key",
    credentialId: apiKey.id,
    secretEnc: fixtureSealed(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(devListenSecrets).values(row);
  },
});
