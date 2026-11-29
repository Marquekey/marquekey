import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { NOTICE_GROUPS, NOTICE_SEVERITIES } from "@marquekey/platform/entries";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./notifications.service.ts";

const Notification = z
  .object({
    id: z.string(),
    type: z.string(),
    group: z.enum(NOTICE_GROUPS),
    severity: z.enum(NOTICE_SEVERITIES),
    mode: liveOrTestSchema.nullable(),
    title: z.string(),
    text: z.string(),
    path: z.string().nullable(),
    fields: z.array(z.object({ label: z.string(), value: z.string() })),
    subject: z.object({ type: z.string(), ref: z.string() }),
    occurredAt: z.string(),
    isRecent: z.boolean(),
    readAt: z.string().nullable(),
  })
  .openapi("Notification");

const list = defineRoute({
  method: "get",
  path: "/v1/notifications",
  operationId: "notifications.list",
  policy: requireCookieSession,
  request: {
    query: PageQuery.extend({
      unread: z.enum(["true", "false"]).optional(),
      severity: z.enum(NOTICE_SEVERITIES).optional(),
      group: z.enum(NOTICE_GROUPS).optional(),
    }),
  },
  responses: {
    200: json(page(Notification).openapi("Notifications")),
    ...problemResponses,
  },
});

const unreadCount = defineRoute({
  method: "get",
  path: "/v1/notifications/unread-count",
  operationId: "notifications.getUnreadCount",
  policy: requireCookieSession,
  responses: { 200: json(z.object({ count: z.number().int() }).openapi("UnreadCount")), ...problemResponses },
});

const markRead = defineRoute({
  method: "post",
  path: "/v1/notifications/{id}/read",
  operationId: "notifications.markRead",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const markAllRead = defineRoute({
  method: "post",
  path: "/v1/notifications/read-all",
  operationId: "notifications.markAllRead",
  policy: requireCookieSession,
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => {
    const query = c.req.valid("query");
    return c.json(
      await listNotifications(c.var.deps, currentPrincipal(c), c.var.locale, {
        unread: query.unread === "true",
        severity: query.severity,
        group: query.group,
        cursor: query.cursor,
        limit: query.limit,
      }),
      200,
    );
  });
  app.openapi(unreadCount, async (c) => c.json(await countUnreadNotifications(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(markAllRead, async (c) => c.json(await markAllNotificationsRead(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(markRead, async (c) =>
    c.json(await markNotificationRead(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
