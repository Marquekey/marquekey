import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { drizzle } from "drizzle-orm/postgres-js";
import { issuerKeys, roots } from "../trust/trust.schema.ts";
import { defineFactory, fixtureId, generateEd25519KeyPair } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type RootRow = typeof roots.$inferInsert;
export type IssuerKeyRow = typeof issuerKeys.$inferInsert;

export const makeRoot = defineFactory<RootRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "root_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    publicKey: `${(ctx.tenant.mode === "live" ? KEY_PREFIXES.publicKeyLive : KEY_PREFIXES.publicKeyTest).prefix}${generateEd25519KeyPair(ctx.random).publicKey.toString("base64url")}`,
    custody: "server",
    privateKeyEnc: fixtureSealed(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(roots).values(row);
  },
});

export const makeIssuerKey = defineFactory<IssuerKeyRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kid: fixtureId(ctx.random, "iss_"),
    publicKey: generateEd25519KeyPair(ctx.random).publicKey.toString("base64url"),
    privateKeyEnc: fixtureSealed(ctx.random),
    status: "active",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(issuerKeys).values(row);
  },
});
