import { z } from "@hono/zod-openapi";
import { emailTemplates } from "@marquekey/db/email-templates";
import { users } from "@marquekey/db/users";
import { defineMessage, LOCALE_CODES, type Locale } from "@marquekey/i18n";
import { EMAIL_DEFAULTS, EMAIL_KEYS, type EmailKey, variablesOf } from "@marquekey/i18n/emails";
import { newId } from "@marquekey/platform/ids";
import { and, eq, isNull } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { brandSelector } from "../brand/brand.service.ts";
import { brandOf, loadTemplate, queueMail } from "../emails/emails.queue.ts";
import { assertKnownVariables, renderEmail, sampleValuesOf } from "../emails/emails.render.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { idSchema } from "../infra/http.ts";
import { ownedProduct } from "../infra/products.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { readSettings } from "../infra/settings.ts";

export const KeyParam = z.object({
  emailKey: z.enum(EMAIL_KEYS as [EmailKey, ...EmailKey[]]).openapi({ example: "magic_link" }),
});
export const LocaleSchema = z.enum(LOCALE_CODES);
const ProductScope = idSchema().nullable();

export const TemplateInput = z
  .strictObject({
    locale: LocaleSchema,
    productId: ProductScope,
    subject: z.string().trim().min(1),
    bodyMd: z.string().trim().min(1),
  })
  .openapi("EmailTemplateInput", {
    example: { locale: "en", productId: null, subject: "Your sign-in link", bodyMd: "Use this link: {{link.url}}" },
  });
export const ScopeQuery = z.object({ locale: LocaleSchema, productId: idSchema().optional() });
export const ListQuery = z.object({ productId: idSchema().optional() });
export const PreviewInput = z
  .strictObject({
    locale: LocaleSchema,
    productId: ProductScope,
    subject: z.string().trim().min(1).optional(),
    bodyMd: z.string().trim().min(1).optional(),
  })
  .openapi("EmailTemplatePreviewInput", { example: { locale: "en", productId: null } });
export const TestInput = PreviewInput;

const TOO_LONG = defineMessage("{field}: longer than the {max} characters allowed");
const NO_NEWLINES = defineMessage("subject: it cannot have line breaks");
const NO_RECIPIENT = defineMessage("the user of this credential has no email address");

type TemplateRow = typeof emailTemplates.$inferSelect;

function sourceOf(row: TemplateRow | undefined) {
  if (!row) {
    return "default" as const;
  }
  return row.productId ? ("product" as const) : ("vendor" as const);
}

function view(key: EmailKey, locale: Locale, row: TemplateRow | undefined) {
  const fallback = EMAIL_DEFAULTS[locale][key];
  return {
    emailKey: key,
    locale,
    productId: row?.productId ?? null,
    subject: row?.subject ?? fallback.subject,
    bodyMd: row?.bodyMd ?? fallback.body,
    source: sourceOf(row),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

type TemplateLimits = Awaited<ReturnType<typeof templateLimits>>;

function templateLimits(db: BaseDeps["db"]) {
  return readSettings(db, ["emails.subjectMaxCharacters", "emails.bodyMaxCharacters"]);
}

function templateIssue(limits: TemplateLimits, key: EmailKey, subject: string, bodyMd: string) {
  const checks = [
    { field: "subject", value: subject, max: limits["emails.subjectMaxCharacters"] },
    { field: "bodyMd", value: bodyMd, max: limits["emails.bodyMaxCharacters"] },
  ];
  for (const { field, value, max } of checks) {
    if (value.length > max) {
      return {
        reason: "too_long",
        error: new AppError("invalid_request", TOO_LONG, { field, max }, { setting: field }),
      };
    }
  }
  if (/[\r\n]/.test(subject)) {
    return {
      reason: "invalid_subject",
      error: new AppError("invalid_request", NO_NEWLINES, {}, { setting: "subject" }),
    };
  }
  try {
    assertKnownVariables(key, subject, bodyMd);
  } catch (error) {
    if (error instanceof AppError) {
      return { reason: "unknown_variable", error };
    }
    throw error;
  }
  return null;
}

async function validate(deps: BaseDeps, key: EmailKey, subject: string, bodyMd: string) {
  const issue = templateIssue(await templateLimits(deps.db), key, subject, bodyMd);
  if (issue) {
    throw issue.error;
  }
}

export async function importedTemplateCheck(db: BaseDeps["db"]) {
  const limits = await templateLimits(db);
  return (row: Record<string, unknown>): string | null => {
    const { key, locale, subject, body_md: bodyMd } = row;
    if (!EMAIL_KEYS.includes(key as EmailKey)) {
      return "unknown_key";
    }
    if (!LOCALE_CODES.includes(locale as Locale)) {
      return "unknown_locale";
    }
    if (typeof subject !== "string" || typeof bodyMd !== "string") {
      return "invalid_text";
    }
    return templateIssue(limits, key as EmailKey, subject, bodyMd)?.reason ?? null;
  };
}

function scopeFilter(principal: Principal, productId: string | null) {
  return and(
    eq(emailTemplates.vendorId, principal.vendorId),
    productId === null ? isNull(emailTemplates.productId) : eq(emailTemplates.productId, productId),
  );
}

export async function listTemplates(deps: BaseDeps, principal: Principal, productId: string | null) {
  if (productId) {
    await ownedProduct(deps.db, principal, productId);
  }
  const rows = await deps.db.select().from(emailTemplates).where(scopeFilter(principal, productId));
  return {
    keys: EMAIL_KEYS.map((key) => ({
      emailKey: key,
      variables: [...variablesOf(key)],
      templates: LOCALE_CODES.map((locale) =>
        view(
          key,
          locale,
          rows.find((row) => row.key === key && row.locale === locale),
        ),
      ),
    })),
  };
}

export async function putTemplate(
  deps: BaseDeps,
  principal: Principal,
  key: EmailKey,
  input: z.infer<typeof TemplateInput>,
) {
  await validate(deps, key, input.subject, input.bodyMd);
  if (input.productId) {
    await ownedProduct(deps.db, principal, input.productId);
  }
  try {
    return await deps.db.transaction(async (tx) => {
      const now = deps.now();
      const values = { subject: input.subject, bodyMd: input.bodyMd, updatedBy: principal.userId, updatedAt: now };
      const [existing] = await tx
        .select()
        .from(emailTemplates)
        .where(
          and(
            scopeFilter(principal, input.productId),
            eq(emailTemplates.key, key),
            eq(emailTemplates.locale, input.locale),
          ),
        )
        .for("update");
      const [row] = existing
        ? await tx
            .update(emailTemplates)
            .set(values)
            .where(and(eq(emailTemplates.vendorId, existing.vendorId), eq(emailTemplates.id, existing.id)))
            .returning()
        : await tx
            .insert(emailTemplates)
            .values({
              id: newId("etp_", now),
              vendorId: principal.vendorId,
              productId: input.productId,
              key,
              locale: input.locale,
              ...values,
            })
            .returning();
      await recordForPrincipal(tx, principal, {
        action: "email_template.updated",
        vendorId: principal.vendorId,
        at: now,
        data: { key, locale: input.locale, productId: input.productId },
      });
      return view(key, input.locale, row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return putTemplate(deps, principal, key, input);
    }
    throw error;
  }
}

export async function resetTemplate(
  deps: BaseDeps,
  principal: Principal,
  key: EmailKey,
  scope: { locale: Locale; productId: string | null },
) {
  if (scope.productId) {
    await ownedProduct(deps.db, principal, scope.productId);
  }
  await deps.db.transaction(async (tx) => {
    const removed = await tx
      .delete(emailTemplates)
      .where(
        and(
          scopeFilter(principal, scope.productId),
          eq(emailTemplates.key, key),
          eq(emailTemplates.locale, scope.locale),
        ),
      )
      .returning({ id: emailTemplates.id });
    if (removed.length > 0) {
      await recordForPrincipal(tx, principal, {
        action: "email_template.updated",
        vendorId: principal.vendorId,
        at: deps.now(),
        data: { key, locale: scope.locale, productId: scope.productId, reset: true },
      });
    }
  });
  return { status: true as const };
}

async function renderSample(
  deps: Deps,
  principal: Principal,
  key: EmailKey,
  input: z.infer<typeof PreviewInput>,
  isTest: boolean,
) {
  if (input.productId) {
    await ownedProduct(deps.db, principal, input.productId);
  }
  const current = await loadTemplate(deps.db, principal.vendorId, input.productId, key, input.locale);
  const subject = input.subject ?? current.subject;
  const bodyMd = input.bodyMd ?? current.bodyMd;
  await validate(deps, key, subject, bodyMd);
  const selector =
    principal.resellerId === null
      ? undefined
      : await brandSelector(deps, principal.vendorId, {
          resellerId: principal.resellerId,
          productId: input.productId,
          locale: input.locale,
        });
  const brand = await brandOf(deps.db, principal.vendorId, deps.now(), selector);
  const rendered = renderEmail({
    locale: input.locale,
    subject,
    bodyMd,
    values: sampleValuesOf(key, brand),
    brand,
    origin: null,
    isTest,
  });
  return { rendered, brand };
}

export async function previewTemplate(
  deps: Deps,
  principal: Principal,
  key: EmailKey,
  input: z.infer<typeof PreviewInput>,
) {
  return (await renderSample(deps, principal, key, input, false)).rendered;
}

export async function sendTestTemplate(
  deps: Deps,
  principal: Principal,
  key: EmailKey,
  input: z.infer<typeof TestInput>,
) {
  const mode = principal.mode === "live" ? "live" : "test";
  const { rendered, brand } = await renderSample(deps, principal, key, input, mode === "test");
  const limit = await readSettings(deps.db, ["emails.sendTestPerHour"]);
  await enforceRateLimit(
    deps.db,
    `emails:test:${principal.vendorId}`,
    { max: limit["emails.sendTestPerHour"], seconds: 3600 },
    deps.now(),
  );
  return deps.db.transaction(async (tx) => {
    const [user] = await tx.select({ email: users.email }).from(users).where(eq(users.id, principal.userId));
    if (!user) {
      throw new AppError("not_found", NO_RECIPIENT);
    }
    const id = await queueMail(
      tx,
      deps,
      { id: principal.vendorId, mode },
      {
        to: user.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        replyTo: brand.supportEmail,
        fromName: brand.name || null,
        secrets: [],
      },
    );
    return { id, to: user.email };
  });
}
