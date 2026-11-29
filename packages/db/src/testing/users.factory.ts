import type { Role } from "@marquekey/platform/roles";
import { drizzle } from "drizzle-orm/postgres-js";
import { memberships } from "../members/members.schema.ts";
import { users } from "../users/users.schema.ts";
import { defineFactory, type FixtureContext, fixtureId, seededRandom } from "./fixtures.ts";

export type UserRow = typeof users.$inferInsert;

export const makeUser = defineFactory<UserRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "usr_"),
    name: "Fixture User",
    email: `${ctx.random.bytes(6).toString("hex")}@example.test`,
    twoFactorEnabled: true,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(users).values(row);
  },
});

export function tenantUserId(vendorId: string, role: Role): string {
  return fixtureId(seededRandom(`tenant-user:${vendorId}:${role}`), "usr_");
}

export async function ensureTenantMember(
  sql: FixtureContext["sql"],
  input: { vendorId: string; role: Role; isInstanceOperator?: boolean },
): Promise<{ userId: string; membershipId: string; email: string }> {
  const userId = tenantUserId(input.vendorId, input.role);
  const membershipId = fixtureId(seededRandom(`tenant-membership:${input.vendorId}:${input.role}`), "mem_");
  const email = `${input.role}.${userId.slice(-10).toLowerCase()}@tenant.test`;
  const db = drizzle(sql);
  await db
    .insert(users)
    .values({
      id: userId,
      name: `Tenant ${input.role}`,
      email,
      emailVerified: true,
      twoFactorEnabled: true,
      isInstanceOperator: input.isInstanceOperator ?? false,
    })
    .onConflictDoNothing();
  await db
    .insert(memberships)
    .values({ id: membershipId, vendorId: input.vendorId, userId, role: input.role })
    .onConflictDoNothing();
  return { userId, membershipId, email };
}
