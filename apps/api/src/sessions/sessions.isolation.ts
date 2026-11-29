import { randomBytes } from "node:crypto";
import { sessions } from "@marquekey/db/sessions";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const now = new Date();
  await drizzle(ctx.sql)
    .insert(sessions)
    .values({
      id: fixtureId(ctx.random, "ses_"),
      token: randomBytes(24).toString("base64url"),
      vendorId: ctx.tenant.vendorId,
      userId: owner.userId,
      expiresAt: new Date(now.getTime() + 86_400_000),
      authMethod: "password",
      secondFactorAt: now,
      authenticatedAt: now,
      lastActiveAt: now,
    });
}
