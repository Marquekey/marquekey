import { z } from "@hono/zod-openapi";
import { TEXT_LANGUAGE_KEY_MAX } from "@marquekey/contracts/text-locales";
import type { Db, Tx } from "@marquekey/db";
import { defineMessage } from "@marquekey/i18n";
import { TEXT_LANGUAGES_MAX } from "@marquekey/platform/text-overrides/text-overrides.settings";
import { AppError } from "./errors.ts";
import { instanceSetting } from "./settings.ts";

export const languageKey = z.string().trim().min(1).max(TEXT_LANGUAGE_KEY_MAX);

export function languageTexts<T extends z.ZodType>(value: T) {
  return z.record(languageKey, value).refine((texts) => Object.keys(texts).length <= TEXT_LANGUAGES_MAX, {
    message: defineMessage("too many languages").id,
  });
}

export function requireEnglish<T extends z.ZodType<Record<string, unknown>>>(texts: T) {
  return texts.refine((value) => "en" in value, { message: defineMessage("en is required").id, path: ["en"] });
}

const TOO_MANY = defineMessage("{field}: more than the {max} languages allowed per text");

export async function assertLanguageCount(db: Db | Tx, texts: Record<string, Record<string, unknown> | undefined>) {
  const max = await instanceSetting(db, "texts.maxLanguages");
  for (const [field, value] of Object.entries(texts)) {
    if (value && Object.keys(value).length > max) {
      throw new AppError("invalid_request", TOO_MANY, { field, max }, { setting: field, limit: max });
    }
  }
}
