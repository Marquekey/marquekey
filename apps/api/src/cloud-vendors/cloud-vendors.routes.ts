import { z } from "@hono/zod-openapi";
import { SUSPENSION_REASONS } from "@marquekey/db/cloud-vendors";
import { VENDOR_STATUSES } from "@marquekey/db/vendors";
import { currentSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../infra/http.ts";
import { suspendVendor, unsuspendVendor } from "./cloud-vendors.service.ts";

const SuspensionInput = z
  .strictObject({
    reason: z.enum(SUSPENSION_REASONS),
    note: z.string().trim().min(1).max(2000).nullable().default(null),
    blockInstances: z.boolean().default(false),
  })
  .openapi("VendorSuspensionInput", {
    example: { reason: "abuse", note: "Phishing pages on the store", blockInstances: false },
  });

const Suspension = z
  .object({
    vendorId: z.string(),
    status: z.enum(VENDOR_STATUSES),
    reason: z.enum(SUSPENSION_REASONS),
    note: z.string().nullable(),
    blockInstances: z.boolean(),
    suspendedBy: z.string().nullable(),
    at: z.string(),
  })
  .openapi("VendorSuspension");

const suspend = defineRoute({
  method: "put",
  path: "/v1/cloud/operator/vendors/{id}/suspension",
  operationId: "cloudOperatorVendors.suspend",
  policy: requireOperator,
  description:
    "Suspends a vendor for abuse or a legal reason: its dashboard, API keys and new checkouts stop; paid orders, renewals and instances keep working unless a legal suspension blocks the instances.",
  request: { params: IdParam, ...body(SuspensionInput) },
  responses: { 200: json(Suspension), ...problemResponses },
});

const unsuspend = defineRoute({
  method: "delete",
  path: "/v1/cloud/operator/vendors/{id}/suspension",
  operationId: "cloudOperatorVendors.unsuspend",
  policy: requireOperator,
  description: "Lifts the suspension; the vendor goes back to the state its billing gives it.",
  request: { params: IdParam },
  responses: {
    200: json(z.object({ vendorId: z.string(), status: z.enum(VENDOR_STATUSES) }).openapi("VendorUnsuspended")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(suspend, async (c) => {
    return c.json(
      await suspendVendor(c.var.deps, currentSession(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    );
  });
  app.openapi(unsuspend, async (c) => {
    return c.json(await unsuspendVendor(c.var.deps, currentSession(c), c.req.valid("param").id), 200);
  });
}
