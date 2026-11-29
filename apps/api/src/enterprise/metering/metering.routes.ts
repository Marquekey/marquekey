import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../../infra/http.ts";
import { UsagePeriod } from "../../usage/usage.schemas.ts";
import { resolveDispute } from "./metering.dispute.ts";
import { overridePeriod, removeOverride } from "./metering.override.ts";
import { previewPeriod } from "./metering.preview.ts";
import { retryPeriod } from "./metering.retry.ts";

const VALUE = z.number().min(0).max(1_000_000_000_000);
const REASON = z.string().trim().min(1).max(500);

const Preview = z
  .object({
    periodId: z.string(),
    status: z.string(),
    estimated: z.boolean(),
    closesAt: z.string(),
    observedMax: z.number(),
    overrideValue: z.number().nullable(),
    included: z.number(),
    prepaidQuantity: z.number(),
    overageUnits: z.number(),
    unitPrice: z.number().int().nullable(),
    amount: z.number().int().nullable(),
    currency: z.string(),
    isBilledSeparately: z.boolean(),
  })
  .openapi("UsagePreview");

const preview = defineRoute({
  method: "get",
  path: "/v1/usage/periods/{id}/preview",
  operationId: "usage.preview",
  policy: requireCredential,
  capability: "usage.metering",
  request: { params: IdParam },
  responses: { 200: json(Preview), ...problemResponses },
});

const override = defineRoute({
  method: "post",
  path: "/v1/usage/periods/{id}/override",
  operationId: "usage.override",
  policy: requireCredential,
  capability: "usage.metering",
  idempotent: "required",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ value: VALUE, reason: REASON })
        .openapi("UsageOverrideInput", { example: { value: 40, reason: "Load test, not production" } }),
    ),
  },
  responses: { 200: json(UsagePeriod), ...problemResponses },
});

const removeOverrideRoute = defineRoute({
  method: "delete",
  path: "/v1/usage/periods/{id}/override",
  operationId: "usage.removeOverride",
  policy: requireCredential,
  capability: "usage.metering",
  request: { params: IdParam },
  responses: { 200: json(UsagePeriod), ...problemResponses },
});

const resolve = defineRoute({
  method: "post",
  path: "/v1/usage/periods/{id}/resolve-dispute",
  operationId: "usage.resolveDispute",
  policy: requireCredential,
  capability: "usage.metering",
  idempotent: "required",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ resolution: z.enum(["keep", "override"]), value: VALUE.optional(), reason: REASON })
        .openapi("UsageDisputeResolution", { example: { resolution: "keep", reason: "The reports are correct" } }),
    ),
  },
  responses: { 200: json(UsagePeriod), ...problemResponses },
});

const retry = defineRoute({
  method: "post",
  path: "/v1/usage/periods/{id}/retry",
  operationId: "usage.retry",
  policy: requireCredential,
  capability: "usage.metering",
  idempotent: "required",
  request: { params: IdParam },
  responses: { 200: json(UsagePeriod), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(preview, async (c) =>
    c.json(await previewPeriod(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(override, async (c) =>
    c.json(await overridePeriod(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(removeOverrideRoute, async (c) =>
    c.json(await removeOverride(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(resolve, async (c) =>
    c.json(await resolveDispute(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(retry, async (c) =>
    c.json(await retryPeriod(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
