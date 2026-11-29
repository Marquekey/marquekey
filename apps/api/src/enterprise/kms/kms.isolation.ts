import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeKmsKey } from "@marquekey/db/testing/kms.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { kmsCredentialsAad } from "./kms.signer.ts";

const UNREACHABLE_VAULT = "https://vault.invalid";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const id = fixtureId(ctx.random, "kms_");
  const { vendorId } = ctx.tenant;
  const credentialsEnc = ctx.seal
    ? await ctx.seal(
        JSON.stringify({ address: UNREACHABLE_VAULT, token: "isolation" }),
        kmsCredentialsAad({ id, vendorId }),
      )
    : undefined;
  await makeKmsKey(ctx, { id, status: "failing", ...(credentialsEnc ? { credentialsEnc } : {}) });
}
