import { z } from "@hono/zod-openapi";
import { NOTICE_GROUPS, NOTICE_SEVERITIES } from "@marquekey/platform/entries";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { listNoticeTypes, updateNoticePreferences } from "./notification-deliveries.service.ts";

const Channels = z.object({ inApp: z.boolean(), email: z.boolean() });

const NoticeTypes = z
  .object({
    groups: z.array(
      z.object({
        id: z.enum(NOTICE_GROUPS),
        name: z.string(),
        types: z.array(
          z.object({
            type: z.string(),
            group: z.enum(NOTICE_GROUPS),
            description: z.string(),
            severity: z.array(z.enum(NOTICE_SEVERITIES)),
            isEligible: z.boolean(),
            isDefault: z.boolean(),
            isMandatory: z.boolean(),
            defaults: Channels,
            inApp: z.boolean(),
            email: z.boolean(),
          }),
        ),
      }),
    ),
  })
  .openapi("NotificationTypes");

const list = defineRoute({
  method: "get",
  path: "/v1/notification-types",
  operationId: "notificationTypes.list",
  policy: requireCookieSession,
  responses: { 200: json(NoticeTypes), ...problemResponses },
});

const set = defineRoute({
  method: "put",
  path: "/v1/notification-preferences",
  operationId: "notificationPreferences.set",
  policy: requireCookieSession,
  request: body(
    z
      .strictObject({
        items: z
          .array(z.strictObject({ eventType: z.string().min(1).max(100), inApp: z.boolean(), email: z.boolean() }))
          .min(1)
          .max(100),
      })
      .openapi("NotificationPreferencesInput", {
        example: { items: [{ eventType: "usage.limit_reached", inApp: true, email: true }] },
      }),
  ),
  responses: { 200: json(NoticeTypes), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listNoticeTypes(c.var.deps, currentPrincipal(c), c.var.locale), 200));
  app.openapi(set, async (c) =>
    c.json(
      await updateNoticePreferences(c.var.deps, currentPrincipal(c), c.req.valid("json").items, c.var.locale),
      200,
    ),
  );
}
