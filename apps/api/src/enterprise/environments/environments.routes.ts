import { z } from "@hono/zod-openapi";
import { ENVIRONMENT_COLOR_PATTERN, ENVIRONMENT_SLUG_PATTERN } from "@marquekey/db/enterprise/environments";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, idSchema, json, problemResponses } from "../../infra/http.ts";
import { archiveEnvironment, createEnvironment, listEnvironments, updateEnvironment } from "./environments.service.ts";

const Slug = z.string().regex(new RegExp(ENVIRONMENT_SLUG_PATTERN)).openapi({ example: "staging" });
const Name = z.string().trim().min(1).max(60);
const Color = z.string().regex(new RegExp(ENVIRONMENT_COLOR_PATTERN));
const SlugParam = z.object({ slug: Slug });

const Environment = z
  .object({
    slug: z.string(),
    mode: z.string(),
    productId: z.string(),
    name: z.string(),
    color: z.string(),
    publicKey: z.string().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Environment");

const EnvironmentCreate = z
  .strictObject({ productId: idSchema(), slug: Slug, name: Name, color: Color })
  .openapi("EnvironmentCreate", { example: { slug: "qa", name: "QA", color: "#7c3aed" } });

const EnvironmentUpdate = z
  .strictObject({ productId: idSchema(), name: Name.optional(), color: Color.optional() })
  .openapi("EnvironmentUpdate", { example: { name: "Pre-production" } });

const EnvironmentArchive = z.strictObject({ productId: idSchema() }).openapi("EnvironmentArchive");

const list = defineRoute({
  method: "get",
  path: "/v1/environments",
  operationId: "environments.list",
  policy: requireCredential,
  capability: "products.environments",
  whenLocked: "open",
  request: { query: z.object({ productId: idSchema().optional() }) },
  responses: { 200: json(z.object({ data: z.array(Environment) })), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/environments",
  operationId: "environments.create",
  policy: requireCredential,
  capability: "products.environments",
  request: body(EnvironmentCreate),
  responses: { 201: json(Environment, "Created"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/environments/{slug}",
  operationId: "environments.update",
  policy: requireCredential,
  capability: "products.environments",
  request: { params: SlugParam, ...body(EnvironmentUpdate) },
  responses: { 200: json(Environment), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/environments/{slug}/archive",
  operationId: "environments.archive",
  policy: requireCredential,
  capability: "products.environments",
  whenLocked: "open",
  request: { params: SlugParam, ...body(EnvironmentArchive) },
  responses: { 200: json(Environment), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listEnvironments(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createEnvironment(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(
      await updateEnvironment(c.var.deps, currentPrincipal(c), c.req.valid("param").slug, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(archive, async (c) =>
    c.json(
      await archiveEnvironment(c.var.deps, currentPrincipal(c), c.req.valid("param").slug, c.req.valid("json")),
      200,
    ),
  );
}
