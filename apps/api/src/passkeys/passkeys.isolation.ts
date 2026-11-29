import { passkeys } from "@marquekey/db/passkeys";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await drizzle(ctx.sql)
    .insert(passkeys)
    .values({
      id: fixtureId(ctx.random, "psk_"),
      name: "Fixture passkey",
      userId: owner.userId,
      credentialID: ctx.random.bytes(16).toString("base64url"),
      publicKey: ctx.random.bytes(77).toString("base64"),
      counter: 0,
      deviceType: "multiDevice",
      backedUp: true,
    });
}
