import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeSiemDestination } from "@marquekey/db/testing/siem.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { siemSecretAad } from "./siem.send.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const id = fixtureId(ctx.random, "siem_");
  const { vendorId } = ctx.tenant;
  const secretEnc = ctx.seal
    ? await ctx.seal(JSON.stringify({ token: "isolation" }), siemSecretAad({ id, vendorId }))
    : undefined;
  await makeSiemDestination(ctx, { id, ...(secretEnc ? { secretEnc } : {}) });
}
