import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { auditChain, auditExportParts, auditExports, auditSettings } from "../enterprise/audit/audit.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type AuditSettingsRow = typeof auditSettings.$inferInsert;
export type AuditChainRow = typeof auditChain.$inferInsert;
export type AuditExportRow = typeof auditExports.$inferInsert;
export type AuditExportPartRow = typeof auditExportParts.$inferInsert;

const FIXTURE_EXPIRY = new Date("2099-01-01T00:00:00Z");

export const makeAuditSettings = defineFactory<AuditSettingsRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    retentionDays: 1_000,
    hashChainEnabled: true,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(auditSettings).values(row).onConflictDoNothing();
  },
});

export const makeAuditChain = defineFactory<AuditChainRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    day: "2026-01-01",
    count: 0,
    hash: createHash("sha256").update(fixtureId(ctx.random, "chain_")).digest("hex"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(auditChain).values(row);
  },
});

export const makeAuditExport = defineFactory<AuditExportRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "aex_"),
    vendorId: ctx.tenant.vendorId,
    filters: {},
    format: "jsonl",
    status: "pending",
    expiresAt: FIXTURE_EXPIRY,
    requestedBy: "usr_fixture",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(auditExports).values(row);
  },
});

export const makeAuditExportPart = defineFactory<AuditExportPartRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    auditExportId: fixtureId(ctx.random, "aex_"),
    seq: 0,
    isLast: true,
    bytesEnc: "",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(auditExportParts).values(row);
  },
});
