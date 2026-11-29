import { drizzle } from "drizzle-orm/postgres-js";
import { activations, offlineRequests } from "../activations/activations.schema.ts";
import { defineFactory, fixtureId, generateEd25519KeyPair } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";

export type ActivationRow = typeof activations.$inferInsert;

const FIXTURE_SEEN_AT = new Date("2026-01-01T00:00:00Z");

export const makeActivation = defineFactory<ActivationRow, { license: LicenseRow } & Partial<ActivationRow>>({
  build: (ctx, { license, ...overrides }) => ({
    id: fixtureId(ctx.random, "act_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    instanceJkt: ctx.random.bytes(32).toString("base64url"),
    instancePublicKey: generateEd25519KeyPair(ctx.random).publicKey.toString("base64url"),
    epoch: 1,
    status: "active",
    firstSeenAt: FIXTURE_SEEN_AT,
    lastSeenAt: FIXTURE_SEEN_AT,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(activations).values(row);
  },
});

export type OfflineRequestRow = typeof offlineRequests.$inferInsert;

export const makeOfflineRequest = defineFactory<OfflineRequestRow, Partial<OfflineRequestRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "ofr_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kind: "activation",
    requestHash: ctx.random.bytes(32).toString("hex"),
    uploadedBy: fixtureId(ctx.random, "usr_"),
    result: {},
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(offlineRequests).values(row);
  },
});
