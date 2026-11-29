import { makeDomainCertificate } from "@marquekey/db/testing/cloud-domains.factory";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { certificateKeyAad } from "../../certificates/certificates.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedProduct(base);
  const id = fixtureId(ctx.random, "crt_");
  const key = `-----BEGIN PRIVATE KEY-----\n${ctx.random.bytes(32).toString("base64")}\n-----END PRIVATE KEY-----\n`;
  const keyEnc = ctx.seal ? await ctx.seal(key, certificateKeyAad({ id })) : fixtureSealed(ctx.random);
  await makeDomainCertificate(ctx, { id, keyEnc });
}
