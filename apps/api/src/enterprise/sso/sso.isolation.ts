import { domains } from "@marquekey/db/domains";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import {
  makeSsoAuthRequest,
  makeSsoConnection,
  makeSsoConnectionDomain,
  makeSsoIdentity,
} from "@marquekey/db/testing/sso.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";
import { ssoSecretAad } from "./sso.service.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const { vendorId } = ctx.tenant;
  const id = fixtureId(ctx.random, "sso_");
  const secretsEnc = ctx.seal ? await ctx.seal("isolation-client-secret", ssoSecretAad({ vendorId, id })) : null;
  await makeSsoConnection(ctx, { id, secretsEnc });
  const domainId = fixtureId(ctx.random, "dom_");
  await drizzle(ctx.sql)
    .insert(domains)
    .values({
      id: domainId,
      vendorId,
      hostname: `sso${ctx.random.bytes(6).toString("hex")}.example.com`,
      verificationToken: `marquekey-verify=${ctx.random.bytes(18).toString("base64url")}`,
      verifiedAt: new Date(),
    });
  await makeSsoConnectionDomain(ctx, { ssoConnectionId: id, domainId });
  const member = await ensureTenantMember(ctx.sql, { vendorId, role: "viewer" });
  await makeSsoIdentity(ctx, { ssoConnectionId: id, userId: member.userId });
  await makeSsoAuthRequest(ctx, {
    ssoConnectionId: id,
    purpose: "test",
    oidcState: null,
    resultSubject: "isolation-subject",
    resultEmail: "someone@example.com",
  });
}
