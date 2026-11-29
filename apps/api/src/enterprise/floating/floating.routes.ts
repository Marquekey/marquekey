import { z } from "@hono/zod-openapi";
import { FLOATING_LEASE_KINDS } from "@marquekey/db/enterprise/floating";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../../infra/http.ts";
import { listLeases, revokeLease } from "./floating.service.ts";

const Lease = z
  .object({
    id: z.string(),
    licenseId: z.string(),
    activationId: z.string(),
    hostname: z.string().nullable(),
    instanceJkt: z.string(),
    kind: z.enum(FLOATING_LEASE_KINDS),
    status: z.enum(["live", "released", "expired"]),
    grantedAt: z.string(),
    expiresAt: z.string(),
    releasedAt: z.string().nullable(),
  })
  .openapi("FloatingLease");

const list = defineRoute({
  method: "get",
  path: "/v1/floating/licenses/{id}/leases",
  operationId: "floating.listLeases",
  policy: requireCredential,
  capability: "licenses.floating",
  whenLocked: "open",
  request: { params: IdParam, query: PageQuery },
  responses: { 200: json(page(Lease)), ...problemResponses },
});

const revoke = defineRoute({
  method: "post",
  path: "/v1/floating/leases/{id}/revoke",
  operationId: "floating.revokeLease",
  policy: requireCredential,
  capability: "licenses.floating",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Lease), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listLeases(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeLease(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
