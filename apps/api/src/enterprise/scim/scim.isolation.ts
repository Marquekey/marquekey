import { memberships } from "@marquekey/db/members";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeRoleDefinition } from "@marquekey/db/testing/roles.factory";
import {
  makeScimGroup,
  makeScimGroupMapping,
  makeScimGroupMember,
  makeScimToken,
  makeScimUser,
} from "@marquekey/db/testing/scim.factory";
import { makeSsoConnection } from "@marquekey/db/testing/sso.factory";
import { ensureTenantMember, makeUser } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const { vendorId } = ctx.tenant;
  const owner = await ensureTenantMember(ctx.sql, { vendorId, role: "owner" });
  await makeProduct(ctx);
  await makeRoleDefinition(ctx);
  const person = await makeUser(ctx);
  await drizzle(ctx.sql)
    .insert(memberships)
    .values({ id: fixtureId(ctx.random, "mem_"), vendorId, userId: person.id, role: "viewer" });
  const ssoConnectionId = fixtureId(ctx.random, "sso_");
  await makeSsoConnection(ctx, { id: ssoConnectionId });
  await makeScimToken(ctx, { ssoConnectionId, createdBy: owner.userId });
  await makeScimUser(ctx, { ssoConnectionId, userId: person.id, displayName: "Isolation viewer" });
  const group = await makeScimGroup(ctx, { ssoConnectionId });
  await makeScimGroupMember(ctx, { scimGroupId: group.id, userId: person.id });
  await makeScimGroupMapping(ctx, { scimGroupId: group.id, role: "viewer", productIds: [ctx.tenant.productId] });
}
