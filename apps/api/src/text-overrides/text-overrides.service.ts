import { z } from "@hono/zod-openapi";
import { TEXT_LANGUAGE_KEY_MAX } from "@marquekey/contracts/text-locales";
import { TEXT_OVERRIDE_LOCALE_PATTERN, textOverrides } from "@marquekey/db/text-overrides";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, isNull, ne } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { idSchema } from "../infra/http.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { TEXT_KEYS, type TextKey } from "./text-overrides.keys.ts";

export const KeyParam = z.object({
  textKey: z.enum(TEXT_KEYS).openapi({ example: "store.headline" }),
});
const LocaleSchema = z
  .string()
  .trim()
  .min(1)
  .max(TEXT_LANGUAGE_KEY_MAX)
  .regex(new RegExp(TEXT_OVERRIDE_LOCALE_PATTERN));
const ProductScope = idSchema().nullable();

export const TextInput = z
  .strictObject({ locale: LocaleSchema, productId: ProductScope, value: z.string().trim().min(1) })
  .openapi("TextOverrideInput", { example: { locale: "en", productId: null, value: "Licenses for your team" } });
export const ListQuery = z.object({ productId: idSchema().optional() });
export const ScopeQuery = z.object({ locale: LocaleSchema, productId: idSchema().optional() });

const TOO_MANY = defineMessage("locale: more than the {max} languages allowed per text");
const TOO_LONG = defineMessage("value: longer than the {max} characters allowed");

function scopeFilter(principal: Principal, productId: string | null) {
  return and(
    eq(textOverrides.vendorId, principal.vendorId),
    productId === null ? isNull(textOverrides.productId) : eq(textOverrides.productId, productId),
  );
}

export async function importedTextCheck(db: BaseDeps["db"]) {
  const max = (await readSettings(db, ["texts.maxCharacters"]))["texts.maxCharacters"];
  return (row: Record<string, unknown>): string | null => {
    if (!TEXT_KEYS.includes(row.key as TextKey)) {
      return "unknown_key";
    }
    if (!new RegExp(TEXT_OVERRIDE_LOCALE_PATTERN).test(String(row.locale))) {
      return "unknown_locale";
    }
    if (typeof row.value !== "string" || row.value.trim() === "") {
      return "invalid_text";
    }
    return row.value.length > max ? "too_long" : null;
  };
}

export async function listTexts(deps: BaseDeps, principal: Principal, productId: string | null) {
  if (productId) {
    await ownedProduct(deps.db, principal, productId);
  }
  const rows = await deps.db.select().from(textOverrides).where(scopeFilter(principal, productId));
  const limits = await readSettings(deps.db, ["texts.maxCharacters"]);
  return {
    maxCharacters: limits["texts.maxCharacters"],
    keys: TEXT_KEYS.map((key) => ({
      textKey: key,
      overrides: rows
        .filter((row) => row.key === key)
        .map((row) => ({ locale: row.locale, value: row.value, updatedAt: row.updatedAt.toISOString() })),
    })),
  };
}

export async function putText(deps: BaseDeps, principal: Principal, key: TextKey, input: z.infer<typeof TextInput>) {
  const limits = await readSettings(deps.db, ["texts.maxCharacters"]);
  const max = limits["texts.maxCharacters"];
  if (input.value.length > max) {
    throw new AppError("invalid_request", TOO_LONG, { max }, { setting: "value" });
  }
  if (input.productId) {
    await ownedProduct(deps.db, principal, input.productId);
  }
  try {
    return await deps.db.transaction(async (tx) => {
      const now = deps.now();
      const [existing] = await tx
        .select()
        .from(textOverrides)
        .where(
          and(
            scopeFilter(principal, input.productId),
            eq(textOverrides.key, key),
            eq(textOverrides.locale, input.locale),
          ),
        )
        .for("update");
      if (!existing) {
        const max = (await readSettings(tx, ["texts.maxLanguages"]))["texts.maxLanguages"];
        const [others] = await tx
          .select({ total: count() })
          .from(textOverrides)
          .where(
            and(
              scopeFilter(principal, input.productId),
              eq(textOverrides.key, key),
              ne(textOverrides.locale, input.locale),
            ),
          );
        if ((others?.total ?? 0) >= max) {
          throw new AppError("invalid_request", TOO_MANY, { max }, { setting: "locale", limit: max });
        }
      }
      const [row] = existing
        ? await tx
            .update(textOverrides)
            .set({ value: input.value, updatedAt: now })
            .where(and(eq(textOverrides.vendorId, existing.vendorId), eq(textOverrides.id, existing.id)))
            .returning()
        : await tx
            .insert(textOverrides)
            .values({
              id: newId("txo_", now),
              vendorId: principal.vendorId,
              productId: input.productId,
              key,
              locale: input.locale,
              value: input.value,
            })
            .returning();
      await recordForPrincipal(tx, principal, {
        action: "text_override.updated",
        vendorId: principal.vendorId,
        at: now,
        data: { key, locale: input.locale, productId: input.productId },
      });
      return {
        textKey: key,
        locale: input.locale,
        productId: input.productId,
        value: row?.value ?? input.value,
        updatedAt: (row?.updatedAt ?? now).toISOString(),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return putText(deps, principal, key, input);
    }
    throw error;
  }
}

export async function resetText(
  deps: BaseDeps,
  principal: Principal,
  key: TextKey,
  scope: { locale: string; productId: string | null },
) {
  if (scope.productId) {
    await ownedProduct(deps.db, principal, scope.productId);
  }
  await deps.db.transaction(async (tx) => {
    const removed = await tx
      .delete(textOverrides)
      .where(
        and(
          scopeFilter(principal, scope.productId),
          eq(textOverrides.key, key),
          eq(textOverrides.locale, scope.locale),
        ),
      )
      .returning({ id: textOverrides.id });
    if (removed.length > 0) {
      await recordForPrincipal(tx, principal, {
        action: "text_override.updated",
        vendorId: principal.vendorId,
        at: deps.now(),
        data: { key, locale: scope.locale, productId: scope.productId, reset: true },
      });
    }
  });
  return { status: true as const };
}
