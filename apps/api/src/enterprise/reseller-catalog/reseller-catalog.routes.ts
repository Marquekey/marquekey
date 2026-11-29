import { z } from "@hono/zod-openapi";
import { Labels } from "../../catalog/catalog.contract.ts";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { defineRoute, json, problemResponses } from "../../infra/http.ts";
import { getResellerCatalog } from "./reseller-catalog.service.ts";

const ResellerCatalog = z
  .object({
    product: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    features: z.array(
      z.object({
        id: z.string(),
        code: z.string(),
        labels: Labels,
        sellable: z.boolean(),
        archivedAt: z.string().nullable(),
      }),
    ),
    limits: z.array(
      z.object({
        id: z.string(),
        code: z.string(),
        featureCode: z.string().nullable(),
        unit: z.string().nullable(),
        labels: Labels,
        archivedAt: z.string().nullable(),
        max: z.number().int().nullable(),
      }),
    ),
    maxActivations: z.number().int().nullable(),
  })
  .openapi("ResellerCatalog", {
    description:
      "the product a reseller resells, with the features and limits its ceiling lets it put in its own plans",
  });

const get = defineRoute({
  method: "get",
  path: "/v1/reseller-catalog",
  operationId: "resellerCatalog.get",
  policy: requireCredential,
  capability: "resellers.issuers",
  whenLocked: "open",
  responses: { 200: json(ResellerCatalog), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) => c.json(await getResellerCatalog(c.var.deps, currentPrincipal(c)), 200));
}
