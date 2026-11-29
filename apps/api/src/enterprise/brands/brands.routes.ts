import { z } from "@hono/zod-openapi";
import { LOCALE_CODES } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../../infra/http.ts";
import { listAssignments, replaceAssignments } from "./brands.service.ts";

const Assignment = z
  .strictObject({
    locale: z.enum(LOCALE_CODES).nullable(),
    brandId: z.string().min(1).max(100),
  })
  .openapi("BrandAssignment");

const Assignments = z
  .object({ data: z.array(z.object({ locale: z.string().nullable(), brandId: z.string() })) })
  .openapi("BrandAssignments");

const AssignmentsInput = z
  .strictObject({ assignments: z.array(Assignment).max(LOCALE_CODES.length + 1) })
  .openapi("BrandAssignmentsInput", {
    example: { assignments: [] },
  });

const list = defineRoute({
  method: "get",
  path: "/v1/products/{id}/brand-assignments",
  operationId: "brandAssignments.list",
  policy: requireCredential,
  capability: "brands.multiple",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Assignments), ...problemResponses },
});

const replace = defineRoute({
  method: "put",
  path: "/v1/products/{id}/brand-assignments",
  operationId: "brandAssignments.replace",
  policy: requireCredential,
  capability: "brands.multiple",
  request: { params: IdParam, ...body(AssignmentsInput) },
  responses: { 200: json(Assignments, "The assignments now stored"), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listAssignments(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(replace, async (c) =>
    c.json(
      await replaceAssignments(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("json").assignments,
      ),
      200,
    ),
  );
}
