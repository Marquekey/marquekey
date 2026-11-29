import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeNotification, makeNotificationEvent } from "@marquekey/db/testing/notifications.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const event = await makeNotificationEvent(ctx);
  await makeNotification(ctx, { userId: owner.userId, event });
}
