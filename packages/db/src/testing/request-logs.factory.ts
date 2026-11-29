import { drizzle } from "drizzle-orm/postgres-js";
import { requestLogs } from "../request-logs/request-logs.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type RequestLogRow = typeof requestLogs.$inferInsert;

const FIXTURE_REQUEST_LOG_AT = new Date("2026-01-01T00:00:00Z");

export const makeRequestLog = defineFactory<RequestLogRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "rql_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    resellerId: ctx.tenant.resellerId,
    mode: ctx.tenant.mode,
    at: FIXTURE_REQUEST_LOG_AT,
    method: "GET",
    route: "/v1/licenses",
    path: "/v1/licenses",
    status: 200,
    durationMs: 12,
    credentialKind: "cookie",
    requestId: fixtureId(ctx.random, "req_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(requestLogs).values(row);
  },
});
