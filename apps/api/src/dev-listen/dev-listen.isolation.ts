import { makeApiKey } from "@marquekey/db/testing/api-keys.factory";
import { makeListenSecret, makeListenSession } from "@marquekey/db/testing/dev-listen.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeWebhookDelivery } from "@marquekey/db/testing/webhooks.factory";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  if (ctx.tenant.mode === "live") {
    return;
  }
  const event = await makeEvent(ctx);
  const apiKey = await makeApiKey(ctx);
  const session = await makeListenSession(ctx, { apiKey });
  await makeListenSecret(ctx, { apiKey });
  await makeWebhookDelivery(ctx, { webhook: null, listenSessionId: session.id, event });
}
