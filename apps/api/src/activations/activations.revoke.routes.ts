import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, json, problemResponses } from "../infra/http.ts";
import { License } from "../licenses/licenses.schemas.ts";
import { revokeLicense } from "./activations.revocation.ts";

const revoke = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/revoke",
  operationId: "licenses.revoke",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(License), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(revoke, async (c) =>
    c.json(await revokeLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
