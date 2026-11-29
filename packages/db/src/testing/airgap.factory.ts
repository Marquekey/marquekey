import { drizzle } from "drizzle-orm/postgres-js";
import { airgapBatches, relays } from "../enterprise/airgap/airgap.schema.ts";
import { defineFactory, fixtureCompositePublicKey, fixtureId } from "./fixtures.ts";

export type AirgapBatchRow = typeof airgapBatches.$inferInsert;
export type RelayRow = typeof relays.$inferInsert;

const FIXTURE_HASH = "0".repeat(64);

export const makeAirgapBatch = defineFactory<AirgapBatchRow, Partial<AirgapBatchRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "agb_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    direction: "in",
    requestCount: 1,
    okCount: 0,
    errorCount: 1,
    inputSha256: FIXTURE_HASH,
    result: [{ requestHash: FIXTURE_HASH, ok: false, code: "invalid_request" }],
    uploadedBy: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(airgapBatches).values(row);
  },
});

export const makeRelay = defineFactory<RelayRow, Partial<RelayRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "rly_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    name: "Fixture relay",
    publicKey: fixtureCompositePublicKey(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(relays).values(row);
  },
});
