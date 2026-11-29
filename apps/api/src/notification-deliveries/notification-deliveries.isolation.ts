import { notificationDeliveries, notificationPreferences } from "@marquekey/db/notifications";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeNotificationEvent } from "@marquekey/db/testing/notifications.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const owner = await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  const event = await makeNotificationEvent(ctx);
  const db = drizzle(ctx.sql);
  await db.insert(notificationDeliveries).values({
    id: fixtureId(ctx.random, "ndl_"),
    vendorId: ctx.tenant.vendorId,
    notificationEventId: event.id,
    userId: owner.userId,
    status: "pending",
    sendAfter: new Date("2026-01-01T00:00:00Z"),
  });
  await db
    .insert(notificationPreferences)
    .values({ userId: owner.userId, vendorId: ctx.tenant.vendorId, eventType: event.type, inApp: true, email: false })
    .onConflictDoNothing();
}
