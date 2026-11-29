import { z } from "@hono/zod-openapi";
import { GRANT_ROLES, GRANT_SUBJECT_KINDS } from "@marquekey/db/enterprise/roles";
import { ACCESS_LEVELS } from "@marquekey/platform/roles";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../../infra/http.ts";
import { PRODUCT_PERMISSIONS } from "../../permissions/permissions.service.ts";
import {
  archiveRole,
  createGrant,
  createRole,
  deleteGrant,
  getRole,
  listGrants,
  listRoles,
  updateRole,
} from "./roles.service.ts";

const Levels = z
  .object(
    Object.fromEntries(PRODUCT_PERMISSIONS.map((permission) => [permission, z.enum(ACCESS_LEVELS)])) as Record<
      (typeof PRODUCT_PERMISSIONS)[number],
      z.ZodEnum<{ [K in (typeof ACCESS_LEVELS)[number]]: K }>
    >,
  )
  .openapi("RolePermissionLevels");

const LevelsInput = z
  .strictObject(
    Object.fromEntries(
      PRODUCT_PERMISSIONS.map((permission) => [permission, z.enum(ACCESS_LEVELS).optional()]),
    ) as Record<
      (typeof PRODUCT_PERMISSIONS)[number],
      z.ZodOptional<z.ZodEnum<{ [K in (typeof ACCESS_LEVELS)[number]]: K }>>
    >,
  )
  .openapi("RolePermissionLevelsInput");

const Role = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    permissions: Levels,
    grantCount: z.number().int(),
    createdAt: z.string(),
    archivedAt: z.string().nullable(),
  })
  .openapi("CustomRole");

const Grant = z
  .object({
    id: z.string(),
    productId: z.string(),
    subjectKind: z.enum(GRANT_SUBJECT_KINDS),
    subjectId: z.string(),
    role: z.enum(GRANT_ROLES).nullable(),
    customRoleId: z.string().nullable(),
    customRoleName: z.string().nullable(),
    createdBy: z.string(),
    createdAt: z.string(),
  })
  .openapi("ProductGrant");

const name = z.string().trim().min(1).max(64);
const GrantParam = z.object({ id: idSchema().openapi({ example: "prg_01J00000000000000000000000" }) });
const customRoleId = idSchema().openapi({ example: "crl_01J00000000000000000000000" });
const description = z.string().trim().max(280).nullable();

const list = defineRoute({
  method: "get",
  path: "/v1/roles",
  operationId: "roles.list",
  policy: requireCredential,
  capability: "auth.productRoles",
  whenLocked: "open",
  request: { query: PageQuery.extend({ archived: z.enum(["include", "only"]).optional() }) },
  responses: { 200: json(page(Role)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/roles/{id}",
  operationId: "roles.get",
  policy: requireCredential,
  capability: "auth.productRoles",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Role), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/roles",
  operationId: "roles.create",
  policy: requireCredential,
  capability: "auth.productRoles",
  request: body(
    z.strictObject({ name, description: description.optional(), permissions: LevelsInput }).openapi("CustomRoleInput", {
      example: {
        name: "Renewals desk",
        description: "Renews and resends keys, reads customers",
        permissions: { "customers:manage": "read", "licenses:manage": "read", "licenses:operate": "full" },
      },
    }),
  ),
  responses: { 201: json(Role, "Created"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/roles/{id}",
  operationId: "roles.update",
  policy: requireCredential,
  capability: "auth.productRoles",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: name.optional(),
          description: description.optional(),
          permissions: LevelsInput.optional(),
        })
        .openapi("CustomRolePatch"),
    ),
  },
  responses: { 200: json(Role), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/roles/{id}/archive",
  operationId: "roles.archive",
  policy: requireCredential,
  capability: "auth.productRoles",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Role, "Archived; its grants stop giving permissions"), ...problemResponses },
});

const listGrantsRoute = defineRoute({
  method: "get",
  path: "/v1/product-grants",
  operationId: "productGrants.list",
  policy: requireCredential,
  capability: "auth.productRoles",
  whenLocked: "open",
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      subjectKind: z.enum(GRANT_SUBJECT_KINDS).optional(),
      subjectId: z.string().min(1).max(64).optional(),
      customRoleId: customRoleId.optional(),
    }),
  },
  responses: { 200: json(page(Grant)), ...problemResponses },
});

const createGrantRoute = defineRoute({
  method: "post",
  path: "/v1/product-grants",
  operationId: "productGrants.create",
  policy: requireCredential,
  capability: "auth.productRoles",
  request: body(
    z
      .strictObject({
        subjectKind: z.enum(GRANT_SUBJECT_KINDS),
        subjectId: idSchema(),
        productId: idSchema(),
        role: z.enum(GRANT_ROLES).optional(),
        customRoleId: z.string().min(1).max(64).optional(),
      })
      .openapi("ProductGrantInput", {
        example: {
          subjectKind: "api_key",
          subjectId: "key_01J00000000000000000000000",
          productId: "prod_01J00000000000000000000000",
          role: "viewer",
        },
      }),
  ),
  responses: { 201: json(Grant, "Created"), ...problemResponses },
});

const deleteGrantRoute = defineRoute({
  method: "delete",
  path: "/v1/product-grants/{id}",
  operationId: "productGrants.delete",
  policy: requireCredential,
  capability: "auth.productRoles",
  whenLocked: "open",
  request: { params: GrantParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listRoles(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(get, async (c) => c.json(await getRole(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(create, async (c) => c.json(await createRole(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201));
  app.openapi(update, async (c) =>
    c.json(await updateRole(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) =>
    c.json(await archiveRole(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(listGrantsRoute, async (c) =>
    c.json(await listGrants(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(createGrantRoute, async (c) =>
    c.json(await createGrant(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(deleteGrantRoute, async (c) =>
    c.json(await deleteGrant(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
