import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "postgres";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, fixtureId } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeUser } from "../testing/users.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";
import { sessions } from "./sessions.schema.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("sessions");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function sessionOf(overrides: Partial<typeof sessions.$inferInsert>) {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  const user = await makeUser(ctx);
  const now = new Date();
  return {
    id: fixtureId(ctx.random, "ses_"),
    token: ctx.random.bytes(16).toString("hex"),
    userId: user.id,
    expiresAt: now,
    authMethod: "password" as const,
    authenticatedAt: now,
    lastActiveAt: now,
    vendorId: ctx.tenant.vendorId,
    ...overrides,
  };
}

test("a web session may have no vendor yet", async () => {
  await drizzle(sql)
    .insert(sessions)
    .values(await sessionOf({ vendorId: null }));
});

test("a CLI session needs its token hash, its maximum mode and its vendor", async () => {
  const cliTokenHash = createHash("sha256").update("cli").digest("hex");
  const insert = async (overrides: Partial<typeof sessions.$inferInsert>) =>
    await pgFailure(
      drizzle(sql)
        .insert(sessions)
        .values(await sessionOf({ kind: "cli", cliTokenHash, modeMax: "test", ...overrides })),
    );
  assert.equal((await insert({ cliTokenHash: null }))?.constraint, "sessions_cli_token");
  assert.equal((await insert({ modeMax: null }))?.constraint, "sessions_cli_mode_max");
  assert.equal((await insert({ vendorId: null }))?.constraint, "sessions_cli_vendor");
  assert.equal(await insert({}), undefined);
});
