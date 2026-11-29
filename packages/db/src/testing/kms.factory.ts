import { drizzle } from "drizzle-orm/postgres-js";
import { kmsKeys } from "../enterprise/kms/kms.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type KmsKeyRow = typeof kmsKeys.$inferInsert;

export const makeKmsKey = defineFactory<KmsKeyRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "kms_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      provider: "vault_transit",
      keyRef: `transit/${id}@1`,
      publicKey: ctx.random.bytes(32).toString("base64url"),
      purpose: "issuer",
      credentialsEnc: fixtureSealed(ctx.random),
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(kmsKeys).values(row);
  },
});
