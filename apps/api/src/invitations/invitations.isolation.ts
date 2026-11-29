import { invitations } from "@marquekey/db/invitations";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { fixtureHash } from "@marquekey/db/testing/values";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await drizzle(ctx.sql)
    .insert(invitations)
    .values({
      id: fixtureId(ctx.random, "inv_"),
      vendorId: ctx.tenant.vendorId,
      email: `${ctx.random.bytes(6).toString("hex")}@invited.test`,
      role: "viewer",
      tokenHash: fixtureHash(ctx.random),
      invitedBy: owner.userId,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
}
