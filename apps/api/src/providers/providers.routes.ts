import { z } from "@hono/zod-openapi";
import { currentPrincipal, PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { listMappings } from "./providers.mappings.ts";
import { requireProviderTeam } from "./providers.policies.ts";
import {
  EventListQuery,
  EventParams,
  MappingListQuery,
  PaymentProvider,
  ProviderCatalogItem,
  ProviderEvent,
  ProviderEventReceived,
  ProviderMapping,
  ProviderSync,
} from "./providers.schemas.ts";
import { getProvider, listProviderCatalog, listProviderEvents, listProviders } from "./providers.service.ts";
import { syncProviderNow } from "./providers.sync.ts";
import { receiveProviderEvent, retryProviderEvent } from "./providers.webhook.ts";

const list = defineRoute({
  method: "get",
  path: "/v1/providers",
  operationId: "providers.list",
  policy: requireProviderTeam,
  request: { query: PageQuery },
  responses: { 200: json(page(PaymentProvider)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/providers/{id}",
  operationId: "providers.get",
  policy: requireProviderTeam,
  request: { params: IdParam },
  responses: { 200: json(PaymentProvider), ...problemResponses },
});

const catalog = defineRoute({
  method: "get",
  path: "/v1/providers/{id}/catalog",
  operationId: "providers.catalog",
  policy: requireProviderTeam,
  description: "Reads the products, variants and prices of the provider so a mapping can pick one.",
  request: { params: IdParam },
  responses: {
    200: json(z.object({ entries: z.array(ProviderCatalogItem) }).openapi("ProviderCatalog")),
    ...problemResponses,
  },
});

const mappings = defineRoute({
  method: "get",
  path: "/v1/providers/{id}/mappings",
  operationId: "providerMappings.list",
  policy: requireProviderTeam,
  request: { params: IdParam, query: PageQuery.extend(MappingListQuery.shape) },
  responses: { 200: json(page(ProviderMapping)), ...problemResponses },
});

const events = defineRoute({
  method: "get",
  path: "/v1/providers/{id}/events",
  operationId: "providerEvents.list",
  policy: requireProviderTeam,
  request: { params: IdParam, query: PageQuery.extend(EventListQuery.shape) },
  responses: { 200: json(page(ProviderEvent)), ...problemResponses },
});

const webhook = defineRoute({
  method: "post",
  path: "/v1/providers/{id}/webhook",
  operationId: "providers.webhook",
  policy: PUBLIC,
  description:
    "Webhook of an external payment source. The raw body is verified with the signature of the provider and the secret of the source. Repeated events, unknown ones and those that cannot be applied answer 200.",
  request: { params: IdParam },
  responses: { 200: json(ProviderEventReceived), ...problemResponses },
});

const sync = defineRoute({
  method: "post",
  path: "/v1/providers/{id}/sync",
  operationId: "providers.sync",
  policy: requireProviderTeam,
  description:
    "Sync now: reads the recent purchases of the source and applies what a lost webhook left behind. Works without a license.",
  request: { params: IdParam },
  responses: { 200: json(ProviderSync), ...problemResponses },
});

const retry = defineRoute({
  method: "post",
  path: "/v1/providers/{id}/events/{eventId}/retry",
  operationId: "providerEvents.retry",
  policy: requireProviderTeam,
  description:
    "Reads the purchase of an event left unmapped, mismatch or pending_purchase and applies it. Works without a license.",
  request: { params: EventParams },
  responses: { 200: json(ProviderEvent), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(webhook, async (c) => {
    const body = await c.req.text();
    await receiveProviderEvent(c.var.deps, c.req.valid("param").id, {
      body,
      header: (name) => c.req.header(name),
    });
    return c.json({ received: true as const }, 200);
  });
  app.openapi(sync, async (c) =>
    c.json(await syncProviderNow(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(retry, async (c) => {
    const { id, eventId } = c.req.valid("param");
    return c.json(await retryProviderEvent(c.var.deps, currentPrincipal(c), id, eventId), 200);
  });
  app.openapi(list, async (c) =>
    c.json(await listProviders(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getProvider(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(catalog, async (c) =>
    c.json(await listProviderCatalog(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(mappings, async (c) =>
    c.json(await listMappings(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(events, async (c) =>
    c.json(
      await listProviderEvents(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
}
