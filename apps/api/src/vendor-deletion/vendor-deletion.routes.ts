import { z } from "@hono/zod-openapi";
import { VENDOR_STATUSES } from "@marquekey/db/vendors";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import {
  cancelCustomerRenewals,
  cancelVendorDeletion,
  getVendorDeletion,
  requestVendorDeletion,
} from "./vendor-deletion.service.ts";

const VendorDeletion = z
  .object({
    slug: z.string(),
    status: z.enum(VENDOR_STATUSES),
    deletionRequestedAt: z.string().nullable(),
    purgeAt: z.string().nullable(),
    subscription: z
      .object({ status: z.string(), cancelAtPeriodEnd: z.boolean(), currentPeriodEnd: z.string().nullable() })
      .nullable(),
    customerSubscriptions: z.array(
      z.object({
        connectionId: z.string(),
        accountId: z.string(),
        connectionStatus: z.string(),
        renewing: z.number().int(),
      }),
    ),
    activeInstances: z.number().int(),
    movedInstances: z.number().int(),
    rootsWithoutBackup: z.array(z.object({ productId: z.string(), productName: z.string() })),
  })
  .openapi("VendorDeletion");

const get = defineRoute({
  method: "get",
  path: "/v1/cloud/vendor/delete",
  operationId: "vendorDeletion.get",
  policy: requireCookieSession,
  description:
    "What deleting the vendor affects: the subscription to the plan, renewing subscriptions of the customers, active instances and live roots without a backup.",
  responses: { 200: json(VendorDeletion), ...problemResponses },
});

const request = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/delete",
  operationId: "vendorDeletion.request",
  policy: requireCookieSession,
  description:
    "Starts the deletion of the vendor: the store and the checkout stop, instances keep refreshing during the grace period and the deletion can be canceled until it ends.",
  request: body(
    z
      .strictObject({ confirm: z.string().max(63) })
      .openapi("VendorDeletionInput", { example: { confirm: "example-inc" } }),
  ),
  responses: { 200: json(VendorDeletion), ...problemResponses },
});

const cancel = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/delete/cancel",
  operationId: "vendorDeletion.cancel",
  policy: requireCookieSession,
  responses: { 200: json(VendorDeletion), ...problemResponses },
});

const cancelRenewals = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/delete/customer-subscriptions/cancel",
  operationId: "vendorDeletion.cancelRenewals",
  policy: requireCookieSession,
  description: "Cancels at the end of their period the live subscriptions of the customers that still renew.",
  responses: { 200: json(VendorDeletion), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) => c.json(await getVendorDeletion(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(request, async (c) =>
    c.json(await requestVendorDeletion(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(cancel, async (c) => c.json(await cancelVendorDeletion(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(cancelRenewals, async (c) => c.json(await cancelCustomerRenewals(c.var.deps, currentPrincipal(c)), 200));
}
