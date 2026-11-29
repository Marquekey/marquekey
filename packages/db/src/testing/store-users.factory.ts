import { drizzle } from "drizzle-orm/postgres-js";
import {
  storeCustomers,
  storeMagicLinks,
  storeSessions,
  storeSocialProviders,
} from "../store-users/store-users.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureHash, fixtureSealed } from "./values.ts";

export type StoreCustomerRow = typeof storeCustomers.$inferInsert;
export type StoreSessionRow = typeof storeSessions.$inferInsert;
export type StoreMagicLinkRow = typeof storeMagicLinks.$inferInsert;
export type StoreSocialProviderRow = typeof storeSocialProviders.$inferInsert;

export const makeStoreCustomer = defineFactory<StoreCustomerRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "scu_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    email: `${ctx.random.bytes(6).toString("hex")}@example.test`,
    locale: "en",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(storeCustomers).values(row);
  },
});

export const makeStoreSession = defineFactory<
  StoreSessionRow,
  { storeCustomer: StoreCustomerRow } & Partial<StoreSessionRow>
>({
  build: (ctx, { storeCustomer, ...overrides }) => ({
    id: fixtureId(ctx.random, "sse_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    storeCustomerId: storeCustomer.id,
    tokenHash: fixtureHash(ctx.random),
    createdAt: new Date("2025-12-01T00:00:00Z"),
    expiresAt: new Date("2025-12-15T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(storeSessions).values(row);
  },
});

export const makeStoreSocialProvider = defineFactory<StoreSocialProviderRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    provider: "google",
    clientId: `client-${ctx.random.bytes(6).toString("hex")}`,
    clientSecretEnc: fixtureSealed(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(storeSocialProviders).values(row);
  },
});

export const makeStoreMagicLink = defineFactory<StoreMagicLinkRow>({
  build: (ctx, overrides) => ({
    tokenHash: fixtureHash(ctx.random),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    email: `${ctx.random.bytes(6).toString("hex")}@example.test`,
    createdAt: new Date("2025-12-01T00:00:00Z"),
    expiresAt: new Date("2025-12-01T00:15:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(storeMagicLinks).values(row);
  },
});
