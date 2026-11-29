import type { Db, Tx } from "@marquekey/db";
import type { notificationEvents } from "@marquekey/db/notifications";
import { defineMessage, type Locale } from "@marquekey/i18n";
import { translate } from "../infra/i18n.ts";
import { readSettings, vendorSetting } from "../infra/settings.ts";
import { renderEvent } from "../notifications/notifications.service.ts";
import type { ChatContent } from "./chat-integrations.providers.ts";

const TEST_TITLE = defineMessage("Test message from Marquekey");
const TEST_TEXT = defineMessage("If you can read this, the integration works.");

export async function vendorLocale(db: Db | Tx, vendorId: string): Promise<Locale> {
  return vendorSetting(db, vendorId, "locales.default");
}

export async function contentOf(db: Db | Tx, event: typeof notificationEvents.$inferSelect): Promise<ChatContent> {
  const settings = await readSettings(db, ["notifications.titleMaxCharacters", "notifications.textMaxCharacters"]);
  const locale = await vendorLocale(db, event.vendorId);
  const rendered = renderEvent(
    { title: settings["notifications.titleMaxCharacters"], text: settings["notifications.textMaxCharacters"] },
    event,
    locale,
  );
  return {
    severity: event.severity,
    isTest: event.mode !== null && event.mode !== "live",
    title: rendered.title,
    text: rendered.text,
    fields: rendered.fields,
  };
}

export function testContent(locale: Locale, isTest: boolean): ChatContent {
  return {
    severity: "info",
    isTest,
    title: translate(locale, TEST_TITLE),
    text: translate(locale, TEST_TEXT),
    fields: [],
  };
}
