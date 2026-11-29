import { makeChatIntegration, makeChatMessage } from "@marquekey/db/testing/chat-integrations.factory";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeNotificationEvent } from "@marquekey/db/testing/notifications.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { chatUrlAad } from "./chat-integrations.send.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const id = fixtureId(ctx.random, "chi_");
  const { vendorId, mode } = ctx.tenant;
  const urlEnc = ctx.seal
    ? await ctx.seal("https://hooks.slack.com/services/T000/B000/ISOLATION", chatUrlAad({ id, vendorId, mode }))
    : undefined;
  const integration = await makeChatIntegration(ctx, { id, ...(urlEnc ? { urlEnc } : {}) });
  const event = await makeNotificationEvent(ctx);
  await makeChatMessage(ctx, { integration, event });
}
