import { currentPrincipal, requireCookieSession } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../../infra/http.ts";
import { createMapping, deleteMapping, updateMapping } from "../../providers/providers.mappings.ts";
import { requireProviderTeam } from "../../providers/providers.policies.ts";
import {
  MappingCreateInput,
  MappingParams,
  MappingPatchInput,
  PaymentProvider,
  ProviderCreateInput,
  ProviderDeleteQuery,
  ProviderMapping,
  ProviderPatchInput,
  ProviderTest,
} from "../../providers/providers.schemas.ts";
import {
  connectProvider,
  disconnectProvider,
  testProvider,
  updateProvider,
} from "../../providers/providers.service.ts";

const create = defineRoute({
  method: "post",
  path: "/v1/providers",
  operationId: "providers.create",
  policy: requireCookieSession,
  capability: "store.providers",
  secrets: ["apiKey", "webhookSecret"],
  request: body(ProviderCreateInput),
  responses: { 201: json(PaymentProvider), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/providers/{id}",
  operationId: "providers.update",
  policy: requireCookieSession,
  capability: "store.providers",
  secrets: ["apiKey", "webhookSecret"],
  request: { params: IdParam, ...body(ProviderPatchInput) },
  responses: { 200: json(PaymentProvider), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/providers/{id}",
  operationId: "providers.delete",
  policy: requireCookieSession,
  capability: "store.providers",
  request: { params: IdParam, query: ProviderDeleteQuery },
  responses: { 200: json(PaymentProvider), ...problemResponses },
});

const probe = defineRoute({
  method: "post",
  path: "/v1/providers/{id}/test",
  operationId: "providers.test",
  policy: requireCookieSession,
  capability: "store.providers",
  request: { params: IdParam },
  responses: { 200: json(ProviderTest), ...problemResponses },
});

const createMap = defineRoute({
  method: "post",
  path: "/v1/providers/{id}/mappings",
  operationId: "providerMappings.create",
  policy: requireProviderTeam,
  capability: "store.providers",
  request: { params: IdParam, ...body(MappingCreateInput) },
  responses: { 201: json(ProviderMapping), ...problemResponses },
});

const updateMap = defineRoute({
  method: "patch",
  path: "/v1/providers/{id}/mappings/{mappingId}",
  operationId: "providerMappings.update",
  policy: requireProviderTeam,
  capability: "store.providers",
  request: { params: MappingParams, ...body(MappingPatchInput) },
  responses: { 200: json(ProviderMapping), ...problemResponses },
});

const removeMap = defineRoute({
  method: "delete",
  path: "/v1/providers/{id}/mappings/{mappingId}",
  operationId: "providerMappings.delete",
  policy: requireProviderTeam,
  capability: "store.providers",
  request: { params: MappingParams },
  responses: { 200: json(ProviderMapping), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(create, async (c) =>
    c.json(await connectProvider(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(await updateProvider(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    const { force, confirm } = c.req.valid("query");
    return c.json(
      await disconnectProvider(c.var.deps, currentPrincipal(c), c.req.valid("param").id, {
        force: force === "true",
        confirm,
      }),
      200,
    );
  });
  app.openapi(probe, async (c) =>
    c.json(await testProvider(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(createMap, async (c) =>
    c.json(await createMapping(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(updateMap, async (c) => {
    const { id, mappingId } = c.req.valid("param");
    return c.json(await updateMapping(c.var.deps, currentPrincipal(c), id, mappingId, c.req.valid("json")), 200);
  });
  app.openapi(removeMap, async (c) => {
    const { id, mappingId } = c.req.valid("param");
    return c.json(await deleteMapping(c.var.deps, currentPrincipal(c), id, mappingId), 200);
  });
}
