import { drizzle } from "drizzle-orm/postgres-js";
import { type ResellerMemberRole, resellerIssuers, resellerMembers } from "../enterprise/resellers/resellers.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { users } from "../users/users.schema.ts";
import { defineFactory, type FixtureContext, fixtureId, generateEd25519KeyPair, seededRandom } from "./fixtures.ts";
import { fixtureSlug } from "./values.ts";

export type ResellerRow = typeof resellers.$inferInsert;
export type ResellerIssuerRow = typeof resellerIssuers.$inferInsert;

export const makeReseller = defineFactory<ResellerRow>({
  build: (ctx, overrides) => ({
    id: ctx.tenant.resellerId ?? fixtureId(ctx.random, "rsl_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    slug: fixtureSlug(ctx.random, "reseller"),
    name: "Fixture Reseller",
    topology: "tenant",
    status: "active",
    vendorAccess: "aggregate",
    ceiling: { features: [], limits: {} },
    contactEmail: "reseller@example.test",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(resellers).values(row).onConflictDoNothing({ target: resellers.id });
  },
});

export const makeResellerIssuer = defineFactory<
  ResellerIssuerRow,
  { reseller: ResellerRow } & Partial<ResellerIssuerRow>
>({
  build: (ctx, { reseller, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: reseller.id,
    kid: fixtureId(ctx.random, "rsli_"),
    publicKey: Buffer.from(generateEd25519KeyPair(ctx.random).publicKey).toString("base64url"),
    cap: ["license.issue", "report.sign"],
    status: "pending",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(resellerIssuers).values(row);
  },
});

export async function ensureResellerMember(
  sql: FixtureContext["sql"],
  input: { vendorId: string; resellerId: string; role: ResellerMemberRole },
): Promise<{ userId: string; email: string }> {
  const userId = fixtureId(seededRandom(`reseller-user:${input.resellerId}:${input.role}`), "usr_");
  const email = `${input.role}.${userId.slice(-10).toLowerCase()}@reseller.test`;
  const db = drizzle(sql);
  await db
    .insert(users)
    .values({ id: userId, name: `Reseller ${input.role}`, email, emailVerified: true, twoFactorEnabled: true })
    .onConflictDoNothing();
  await db
    .insert(resellerMembers)
    .values({ vendorId: input.vendorId, resellerId: input.resellerId, userId, role: input.role })
    .onConflictDoUpdate({ target: [resellerMembers.resellerId, resellerMembers.userId], set: { role: input.role } });
  return { userId, email };
}
