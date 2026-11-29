import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses, StatusResponse } from "../infra/http.ts";
import {
  KeyParam,
  ListQuery,
  LocaleSchema,
  listTemplates,
  PreviewInput,
  previewTemplate,
  putTemplate,
  resetTemplate,
  ScopeQuery,
  sendTestTemplate,
  TemplateInput,
  TestInput,
} from "./email-templates.service.ts";

const Template = z
  .object({
    emailKey: z.string(),
    locale: LocaleSchema,
    productId: z.string().nullable(),
    subject: z.string(),
    bodyMd: z.string(),
    source: z.enum(["default", "vendor", "product"]),
    updatedAt: z.string().nullable(),
  })
  .openapi("EmailTemplate");

const TemplateKeys = z
  .object({
    keys: z.array(z.object({ emailKey: z.string(), variables: z.array(z.string()), templates: z.array(Template) })),
  })
  .openapi("EmailTemplates");

const Preview = z.object({ subject: z.string(), html: z.string(), text: z.string() }).openapi("EmailPreview");

const SentTest = z.object({ id: z.string(), to: z.string() }).openapi("EmailTestSent");

const list = defineRoute({
  method: "get",
  path: "/v1/email-templates",
  operationId: "emailTemplates.list",
  policy: requireCredential,
  request: { query: ListQuery },
  responses: { 200: json(TemplateKeys), ...problemResponses },
});

const put = defineRoute({
  method: "put",
  path: "/v1/email-templates/{emailKey}",
  operationId: "emailTemplates.put",
  policy: requireCredential,
  request: { params: KeyParam, ...body(TemplateInput) },
  responses: { 200: json(Template), ...problemResponses },
});

const reset = defineRoute({
  method: "delete",
  path: "/v1/email-templates/{emailKey}",
  operationId: "emailTemplates.reset",
  policy: requireCredential,
  request: { params: KeyParam, query: ScopeQuery },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const preview = defineRoute({
  method: "post",
  path: "/v1/email-templates/{emailKey}/preview",
  operationId: "emailTemplates.preview",
  policy: requireCredential,
  request: { params: KeyParam, ...body(PreviewInput) },
  responses: { 200: json(Preview), ...problemResponses },
});

const sendTest = defineRoute({
  method: "post",
  path: "/v1/email-templates/{emailKey}/send-test",
  operationId: "emailTemplates.sendTest",
  policy: requireCredential,
  request: { params: KeyParam, ...body(TestInput) },
  responses: { 200: json(SentTest), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listTemplates(c.var.deps, currentPrincipal(c), c.req.valid("query").productId ?? null), 200),
  );
  app.openapi(put, async (c) =>
    c.json(await putTemplate(c.var.deps, currentPrincipal(c), c.req.valid("param").emailKey, c.req.valid("json")), 200),
  );
  app.openapi(reset, async (c) => {
    const query = c.req.valid("query");
    return c.json(
      await resetTemplate(c.var.deps, currentPrincipal(c), c.req.valid("param").emailKey, {
        locale: query.locale,
        productId: query.productId ?? null,
      }),
      200,
    );
  });
  app.openapi(preview, async (c) =>
    c.json(
      await previewTemplate(c.var.deps, currentPrincipal(c), c.req.valid("param").emailKey, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(sendTest, async (c) =>
    c.json(
      await sendTestTemplate(c.var.deps, currentPrincipal(c), c.req.valid("param").emailKey, c.req.valid("json")),
      200,
    ),
  );
}
