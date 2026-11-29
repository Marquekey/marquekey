import { drizzle } from "drizzle-orm/postgres-js";
import { dataExports, dataImports } from "../cloud-data/cloud-data.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type DataExportRow = typeof dataExports.$inferInsert;
export type DataImportRow = typeof dataImports.$inferInsert;

export const makeDataExport = defineFactory<DataExportRow, { requestedBy: string } & Partial<DataExportRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "exp_"),
    vendorId: ctx.tenant.vendorId,
    status: "ready",
    scope: "both",
    objectKey: `exports/${ctx.random.bytes(8).toString("hex")}.zip`,
    sha256: ctx.random.bytes(32).toString("hex"),
    expiresAt: new Date("2026-02-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(dataExports).values(row);
  },
});

export const makeDataImport = defineFactory<DataImportRow, { createdBy: string } & Partial<DataImportRow>>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "imp_"),
    vendorId: ctx.tenant.vendorId,
    source: "csv",
    scope: "test",
    status: "applied",
    report: { rows: 3 },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(dataImports).values(row);
  },
});
