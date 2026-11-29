import { z } from "@hono/zod-openapi";
import { modeSchema } from "@marquekey/contracts/primitives";
import { CHAT_BROKEN_CODES, CHAT_PROVIDERS } from "@marquekey/db/chat-integrations";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { testContent } from "./chat-integrations.message.ts";
import {
  createChatIntegration,
  deleteChatIntegration,
  getChatIntegration,
  listChatIntegrations,
  testChatIntegration,
  updateChatIntegration,
} from "./chat-integrations.service.ts";

const ChatIntegration = z
  .object({
    id: z.string(),
    mode: modeSchema,
    provider: z.enum(CHAT_PROVIDERS),
    name: z.string(),
    isEnabled: z.boolean(),
    urlHost: z.string(),
    eventTypes: z.array(z.string()),
    errorCode: z.enum(CHAT_BROKEN_CODES).nullable(),
    errorAt: z.string().nullable(),
    lastSentAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("ChatIntegration");

const url = z.string().trim().min(1).max(2000);
const name = z.string().trim().min(1).max(80);
const eventTypes = z.array(z.string().min(1).max(100)).max(100);

const list = defineRoute({
  method: "get",
  path: "/v1/chat-integrations",
  operationId: "chatIntegrations.list",
  policy: requireCookieSession,
  request: { query: PageQuery },
  responses: { 200: json(page(ChatIntegration)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/chat-integrations/{id}",
  operationId: "chatIntegrations.get",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(ChatIntegration), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/chat-integrations",
  operationId: "chatIntegrations.create",
  policy: requireCookieSession,
  secrets: ["url"],
  request: body(
    z.strictObject({ provider: z.enum(CHAT_PROVIDERS), name, url, eventTypes }).openapi("ChatIntegrationInput", {
      example: {
        provider: "slack",
        name: "Sales channel",
        url: "https://hooks.slack.com/services/T000/B000/XXXX",
        eventTypes: ["sales.contact_received"],
      },
    }),
  ),
  responses: { 201: json(ChatIntegration, "Created; the address is never returned again"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/chat-integrations/{id}",
  operationId: "chatIntegrations.update",
  policy: requireCookieSession,
  secrets: ["url"],
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: name.optional(),
          url: url.optional(),
          eventTypes: eventTypes.optional(),
          isEnabled: z.boolean().optional(),
        })
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("ChatIntegrationPatch", { example: { isEnabled: false } }),
    ),
  },
  responses: { 200: json(ChatIntegration), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/chat-integrations/{id}",
  operationId: "chatIntegrations.delete",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const test = defineRoute({
  method: "post",
  path: "/v1/chat-integrations/{id}/test",
  operationId: "chatIntegrations.test",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: {
    200: json(
      z
        .object({ ok: z.boolean(), code: z.enum(["retry", "rejected", "broken"]).nullable() })
        .openapi("ChatIntegrationTest"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listChatIntegrations(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getChatIntegration(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createChatIntegration(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(
      await updateChatIntegration(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(remove, async (c) => {
    await deleteChatIntegration(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(test, async (c) => {
    const principal = currentPrincipal(c);
    return c.json(
      await testChatIntegration(
        c.var.deps,
        principal,
        c.req.valid("param").id,
        testContent(c.var.locale, principal.mode !== "live"),
      ),
      200,
    );
  });
}
