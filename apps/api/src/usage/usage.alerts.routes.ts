import { z } from "@hono/zod-openapi";
import { limitKeySchema } from "@marquekey/contracts/primitives";
import { ALERT_NOTIFY, ALERT_TARGETS } from "@marquekey/db/meters";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../infra/http.ts";
import { createRule, deleteRule, listRules, updateRule } from "./usage.alerts.service.ts";

const Threshold = z.number().int().min(1).max(200);

const AlertRule = z
  .object({
    id: z.string(),
    productId: z.string(),
    target: z.enum(ALERT_TARGETS),
    key: z.string(),
    thresholdPercent: z.number().int(),
    notify: z.enum(ALERT_NOTIFY),
    enabled: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("UsageAlertRule");

const list = defineRoute({
  method: "get",
  path: "/v1/usage/alert-rules",
  operationId: "usageAlertRules.list",
  policy: requireCredential,
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(AlertRule)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/usage/alert-rules",
  operationId: "usageAlertRules.create",
  policy: requireCredential,
  description:
    "Alerts once per rule, license and period when a meter (against included plus prepaid) or a license limit reaches the threshold.",
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        target: z.enum(ALERT_TARGETS),
        key: limitKeySchema,
        thresholdPercent: Threshold,
        notify: z.enum(ALERT_NOTIFY).default("vendor"),
        enabled: z.boolean().default(true),
      })
      .openapi("UsageAlertRuleInput", {
        example: { productId: "prod_01J...", target: "meter", key: "seats", thresholdPercent: 80, notify: "both" },
      }),
  ),
  responses: { 201: json(AlertRule), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/usage/alert-rules/{id}",
  operationId: "usageAlertRules.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          thresholdPercent: Threshold.optional(),
          notify: z.enum(ALERT_NOTIFY).optional(),
          enabled: z.boolean().optional(),
        })
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("UsageAlertRulePatch", { example: { enabled: false } }),
    ),
  },
  responses: { 200: json(AlertRule), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/usage/alert-rules/{id}",
  operationId: "usageAlertRules.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listRules(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createRule(c.var.deps, currentPrincipal(c), productId, input), 201);
  });
  app.openapi(update, async (c) =>
    c.json(await updateRule(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    await deleteRule(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
}
