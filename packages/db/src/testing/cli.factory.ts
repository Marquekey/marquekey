import { drizzle } from "drizzle-orm/postgres-js";
import { CLI_USER_CODE_LENGTH, CLI_USER_CODE_LETTERS, cliLogins } from "../cli/cli.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { ensureTenantMember, tenantUserId } from "./users.factory.ts";
import { fixtureHash } from "./values.ts";

export type CliLoginRow = typeof cliLogins.$inferInsert;

export const makeCliLogin = defineFactory<CliLoginRow>({
  build: (ctx, overrides) => {
    const now = new Date();
    const userCode = [...ctx.random.bytes(CLI_USER_CODE_LENGTH)]
      .map((byte) => CLI_USER_CODE_LETTERS[byte % CLI_USER_CODE_LETTERS.length])
      .join("");
    return {
      id: fixtureId(ctx.random, "clg_"),
      vendorId: ctx.tenant.vendorId,
      secretHash: fixtureHash(ctx.random),
      userCode,
      clientName: "marquekey",
      clientVersion: "1.0.0",
      hostname: "fixture-host",
      os: "linux",
      arch: "amd64",
      ipTruncated: "192.0.2.0/24",
      requestedMode: ctx.tenant.mode === "live" ? "live" : "test",
      status: "redeemed",
      approvedBy: tenantUserId(ctx.tenant.vendorId, "owner"),
      approvedAt: now,
      expiresAt: new Date(now.getTime() + 600_000),
      createdAt: now,
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    if (row.vendorId && row.approvedBy === tenantUserId(row.vendorId, "owner")) {
      await ensureTenantMember(ctx.sql, { vendorId: row.vendorId, role: "owner" });
    }
    await drizzle(ctx.sql).insert(cliLogins).values(row);
  },
});
