import { makeEvent } from "@marquekey/db/testing/events.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeWebhook, makeWebhookDelivery } from "@marquekey/db/testing/webhooks.factory";
import { webhookSecretAad } from "./webhooks.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const id = fixtureId(ctx.random, "wh_");
  const { vendorId, mode } = ctx.tenant;
  const secretEnc = ctx.seal ? await ctx.seal(`mk_whsec_${id}`, webhookSecretAad({ id, vendorId, mode })) : undefined;
  const hook = await makeWebhook(ctx, { id, ...(secretEnc ? { secretEnc } : {}) });
  const event = await makeEvent(ctx);
  await makeWebhookDelivery(ctx, { webhook: hook, event, status: "dead" });
  await makeWebhookDelivery(ctx, {
    webhook: hook,
    event,
    status: "delivered",
    deliveredAt: event.at,
  });
}
