import { z } from "@hono/zod-openapi";
import { currentPrincipal, currentSession, requireCookieSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { notFound } from "../infra/errors.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { SUPPORT_RESOURCES } from "./cloud-support-access.reads.ts";
import {
  approveSupportAccess,
  endOperatorGrant,
  listOperatorGrants,
  listVendorGrants,
  refuseSupportWrite,
  requestSupportAccess,
  revokeSupportAccess,
  viewSupportAccess,
} from "./cloud-support-access.service.ts";

const GRANT_STATES = ["pending", "active", "ended", "revoked", "rejected"] as const;

const Grant = z
  .object({
    id: z.string(),
    vendorId: z.string(),
    vendorName: z.string().optional(),
    operatorEmail: z.string().optional(),
    reason: z.string(),
    durationHours: z.number().int(),
    state: z.enum(GRANT_STATES),
    requestedAt: z.string(),
    approvedAt: z.string().nullable(),
    expiresAt: z.string(),
    revokedAt: z.string().nullable(),
  })
  .openapi("SupportAccessGrant");

const GrantRequest = z
  .strictObject({
    reason: z.string().trim().min(1).max(500),
    durationHours: z.number().int().min(1),
  })
  .openapi("SupportAccessRequest", { example: { reason: "Customer reported failing activations", durationHours: 4 } });

const ViewParams = z.object({ id: idSchema(), resource: z.enum(SUPPORT_RESOURCES) });
const VendorParams = z.object({ id: idSchema() });

const View = z
  .object({ data: z.array(z.record(z.string(), z.unknown())), nextCursor: z.string().nullable() })
  .openapi("SupportAccessView");

const request = defineRoute({
  method: "post",
  path: "/v1/cloud/operator/vendors/{id}/support-access",
  operationId: "cloudSupportAccess.request",
  policy: requireOperator,
  description:
    "Asks the owners of a vendor for read-only support access with a reason and a duration; nothing is readable until an owner approves it.",
  request: { params: VendorParams, ...body(GrantRequest) },
  responses: { 200: json(Grant), ...problemResponses },
});

const listOperator = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/support-access",
  operationId: "cloudSupportAccess.listOperator",
  policy: requireOperator,
  description: "The support access requests of the signed-in operator, newest first.",
  request: { query: PageQuery },
  responses: { 200: json(page(Grant)), ...problemResponses },
});

const view = defineRoute({
  method: "get",
  path: "/v1/cloud/operator/support-access/{id}/{resource}",
  operationId: "cloudSupportAccess.view",
  policy: requireOperator,
  description:
    "Reads one resource of the vendor (products, plans, licenses, activations, events or webhook deliveries) while the support access is approved and running. Every view is recorded in the audit of the vendor and of the instance.",
  request: { params: ViewParams, query: PageQuery },
  responses: { 200: json(View), ...problemResponses },
});

const REFUSED_WRITES = [
  ["post", "cloudSupportAccess.refuseWritePost"],
  ["put", "cloudSupportAccess.refuseWritePut"],
  ["patch", "cloudSupportAccess.refuseWritePatch"],
  ["delete", "cloudSupportAccess.refuseWriteDelete"],
] as const;

const refuseWrites = REFUSED_WRITES.map(([method, operationId]) =>
  defineRoute({
    method,
    path: "/v1/cloud/operator/support-access/{id}/{resource}",
    operationId,
    policy: requireOperator,
    description:
      "A support access only reads: any write to one of its resources is refused with support_access_read_only right after the operator check, without looking up the access or reading the body, and changes nothing.",
    request: { params: ViewParams },
    responses: {
      ...problemResponses,
      403: { ...problemResponses[403], description: "Always support_access_read_only once the operator check passes" },
    },
  }),
);

const endOperator = defineRoute({
  method: "delete",
  path: "/v1/cloud/operator/support-access/{id}",
  operationId: "cloudSupportAccess.end",
  policy: requireOperator,
  description: "The operator withdraws a request or ends an approved support access.",
  request: { params: IdParam },
  responses: { 200: json(Grant), ...problemResponses },
});

const listVendor = defineRoute({
  method: "get",
  path: "/v1/cloud/support-access",
  operationId: "cloudSupportAccess.list",
  policy: requireCookieSession,
  description: "The support access requests of the vendor, newest first; owners only.",
  request: { query: PageQuery },
  responses: { 200: json(page(Grant)), ...problemResponses },
});

const approve = defineRoute({
  method: "post",
  path: "/v1/cloud/support-access/{id}/approve",
  operationId: "cloudSupportAccess.approve",
  policy: requireCookieSession,
  description: "An owner approves a pending request; the time starts to run when it is approved.",
  request: { params: IdParam },
  responses: { 200: json(Grant), ...problemResponses },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/cloud/support-access/{id}",
  operationId: "cloudSupportAccess.revoke",
  policy: requireCookieSession,
  description:
    "Any owner rejects a pending request or revokes an approved one; the next request of the operator fails.",
  request: { params: IdParam },
  responses: { 200: json(Grant), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(request, async (c) =>
    c.json(
      await requestSupportAccess(c.var.deps, currentSession(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(listOperator, async (c) =>
    c.json(await listOperatorGrants(c.var.deps, currentSession(c), c.req.valid("query")), 200),
  );
  app.openapi(view, async (c) => {
    const { id, resource } = c.req.valid("param");
    return c.json(await viewSupportAccess(c.var.deps, currentSession(c), id, resource, c.req.valid("query")), 200);
  });
  for (const refuseWrite of refuseWrites) {
    app.openapi(refuseWrite, refuseSupportWrite, (result) => {
      if (!result.success) {
        throw notFound("route");
      }
      return undefined;
    });
  }
  app.openapi(endOperator, async (c) =>
    c.json(await endOperatorGrant(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
  app.openapi(listVendor, async (c) =>
    c.json(await listVendorGrants(c.var.deps, currentPrincipal(c).vendorId, c.req.valid("query")), 200),
  );
  app.openapi(approve, async (c) =>
    c.json(await approveSupportAccess(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeSupportAccess(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
