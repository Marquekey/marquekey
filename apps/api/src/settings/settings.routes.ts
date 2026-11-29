import { z } from "@hono/zod-openapi";
import { SMTP_SECURITY, SmtpInputSchema } from "../emails/emails.smtp.ts";
import { currentPrincipal, currentSession, requireCredential, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import {
  getEmailSettings,
  instanceTarget,
  listSettings,
  sendTestEmail,
  updateEmailSettings,
  updateSettings,
  vendorTarget,
} from "./settings.service.ts";

const Setting = z
  .object({
    name: z.string(),
    label: z.string(),
    group: z.string(),
    value: z.unknown(),
    default: z.unknown(),
    isDefault: z.boolean(),
    isReadOnly: z.boolean(),
    isPlanControlled: z.boolean(),
    schema: z.record(z.string(), z.unknown()),
  })
  .openapi("Setting");

const VendorSettings = z.object({ settings: z.array(Setting) }).openapi("VendorSettings");

const InstanceSettings = z.object({ publicUrl: z.string(), settings: z.array(Setting) }).openapi("InstanceSettings");

const SettingChanges = z
  .strictObject({
    changes: z
      .array(z.strictObject({ name: z.string().min(1).max(100), value: z.unknown() }))
      .min(1)
      .max(50),
  })
  .openapi("SettingChanges", { example: { changes: [{ name: "events.retentionDays", value: 400 }] } });

const EmailSettings = z
  .object({
    isConfigured: z.boolean(),
    host: z.string().nullable(),
    port: z.number().int().nullable(),
    security: z.enum(SMTP_SECURITY).nullable(),
    username: z.string().nullable(),
    hasStoredCredential: z.boolean(),
    from: z.string().nullable(),
  })
  .openapi("EmailSettings");

const EmailSettingsInput = SmtpInputSchema.openapi("EmailSettingsInput", {
  example: {
    host: "smtp.marquekey.com",
    port: 587,
    security: "starttls",
    username: "mailer",
    from: "Marquekey <no-reply@marquekey.com>",
  },
});

const list = defineRoute({
  method: "get",
  path: "/v1/settings",
  operationId: "settings.list",
  policy: requireCredential,
  responses: { 200: json(VendorSettings), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/settings",
  operationId: "settings.update",
  policy: requireCredential,
  request: body(SettingChanges),
  responses: { 200: json(VendorSettings), ...problemResponses },
});

const listInstance = defineRoute({
  method: "get",
  path: "/v1/settings/instance",
  operationId: "instanceSettings.list",
  policy: requireOperator,
  responses: { 200: json(InstanceSettings), ...problemResponses },
});

const updateInstance = defineRoute({
  method: "patch",
  path: "/v1/settings/instance",
  operationId: "instanceSettings.update",
  policy: requireOperator,
  request: body(SettingChanges),
  responses: { 200: json(InstanceSettings), ...problemResponses },
});

const getEmail = defineRoute({
  method: "get",
  path: "/v1/settings/email",
  operationId: "emailSettings.get",
  policy: requireOperator,
  responses: { 200: json(EmailSettings), ...problemResponses },
});

const updateEmail = defineRoute({
  method: "put",
  path: "/v1/settings/email",
  operationId: "emailSettings.update",
  policy: requireOperator,
  secrets: ["password"],
  request: body(EmailSettingsInput),
  responses: { 200: json(EmailSettings), ...problemResponses },
});

const testEmail = defineRoute({
  method: "post",
  path: "/v1/settings/email/test",
  operationId: "emailSettings.test",
  policy: requireOperator,
  responses: {
    200: json(z.object({ status: z.literal("sent"), to: z.string() }).openapi("EmailSettingsTest")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json({ settings: await listSettings(c.var.deps, vendorTarget(currentPrincipal(c)), c.var.locale) }, 200),
  );
  app.openapi(update, async (c) => {
    const target = vendorTarget(currentPrincipal(c));
    const settings = await updateSettings(c.var.deps, target, c.req.valid("json").changes, c.var.locale);
    return c.json({ settings }, 200);
  });
  app.openapi(listInstance, async (c) => {
    const target = instanceTarget(currentSession(c).userId);
    const settings = await listSettings(c.var.deps, target, c.var.locale);
    return c.json({ publicUrl: c.var.deps.config.MARQUEKEY_PUBLIC_URL, settings }, 200);
  });
  app.openapi(updateInstance, async (c) => {
    const target = instanceTarget(currentSession(c).userId);
    const settings = await updateSettings(c.var.deps, target, c.req.valid("json").changes, c.var.locale);
    return c.json({ publicUrl: c.var.deps.config.MARQUEKEY_PUBLIC_URL, settings }, 200);
  });
  app.openapi(getEmail, async (c) => c.json(await getEmailSettings(c.var.deps), 200));
  app.openapi(testEmail, async (c) => c.json(await sendTestEmail(c.var.deps, currentSession(c).user), 200));
  app.openapi(updateEmail, async (c) =>
    c.json(await updateEmailSettings(c.var.deps, currentSession(c).userId, c.req.valid("json")), 200),
  );
}
