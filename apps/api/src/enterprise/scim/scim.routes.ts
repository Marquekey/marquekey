import { z } from "@hono/zod-openapi";
import { GRANT_ROLES } from "@marquekey/db/enterprise/roles";
import { currentPrincipal, requireCookieSession } from "../../infra/authz.ts";
import type { App, ScimPrincipal } from "../../infra/context.ts";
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
import { scimResourceTypes, scimSchemas, scimServiceProviderConfig } from "./scim.discovery.ts";
import {
  createScimGroup,
  deleteScimGroup,
  getScimGroup,
  listScimGroups,
  patchScimGroup,
  replaceScimGroup,
} from "./scim.groups.ts";
import { createMapping, deleteMapping, listScimGroupsForVendor } from "./scim.mappings.ts";
import { requireScimToken } from "./scim.policies.ts";
import {
  SCIM_MEDIA_TYPE,
  ScimDocumentSchema,
  ScimGroupInputSchema,
  ScimGroupListQuerySchema,
  ScimGroupQuerySchema,
  ScimListQuerySchema,
  ScimPatchSchema,
  ScimUserInputSchema,
} from "./scim.schemas.ts";
import { createScimToken, listScimTokens, revokeScimToken, SCIM_TOKEN_STATUSES } from "./scim.service.ts";
import {
  createScimUser,
  deleteScimUser,
  getScimUser,
  listScimUsers,
  patchScimUser,
  replaceScimUser,
} from "./scim.users.ts";

const SCIM_HEADERS = { "content-type": SCIM_MEDIA_TYPE };

const ScimToken = z
  .object({
    id: z.string(),
    prefix: z.string(),
    connection: z.object({ id: z.string(), name: z.string() }),
    createdBy: z.object({ id: z.string(), email: z.string() }),
    status: z.enum(SCIM_TOKEN_STATUSES),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi("ScimToken");

const ScimMapping = z
  .object({
    id: z.string(),
    scimGroupId: z.string(),
    role: z.enum(GRANT_ROLES).nullable(),
    customRoleId: z.string().nullable(),
    customRoleName: z.string().nullable(),
    productIds: z.array(z.string()).nullable(),
    createdAt: z.string(),
  })
  .openapi("ScimMapping");

const ScimGroupView = z
  .object({
    id: z.string(),
    displayName: z.string(),
    externalId: z.string().nullable(),
    connection: z.object({ id: z.string(), name: z.string() }),
    memberCount: z.number().int(),
    mappings: z.array(ScimMapping),
    createdAt: z.string(),
  })
  .openapi("ScimGroup");

const customRoleId = idSchema().openapi({ example: "crl_01J00000000000000000000000" });

const productId = idSchema().openapi({ example: "prod_01J00000000000000000000000" });

const listTokens = defineRoute({
  method: "get",
  path: "/v1/scim/tokens",
  operationId: "scimTokens.list",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  responses: {
    200: json(z.object({ baseUrl: z.string(), items: z.array(ScimToken) }).openapi("ScimTokens")),
    ...problemResponses,
  },
});

const createToken = defineRoute({
  method: "post",
  path: "/v1/scim/tokens",
  operationId: "scimTokens.create",
  policy: requireCookieSession,
  capability: "auth.sso",
  secrets: ["token"],
  request: body(
    z
      .strictObject({
        ssoConnectionId: idSchema(),
        expiresInDays: z.number().int().min(1).max(3650).nullable(),
      })
      .openapi("ScimTokenInput", { example: { ssoConnectionId: "sso_01JB7Q2M4X8Z3D5F6G7H8J9K0M", expiresInDays: 90 } }),
  ),
  responses: {
    201: json(
      z
        .object({ token: z.string(), baseUrl: z.string(), scimToken: ScimToken })
        .openapi("CreatedScimTokenOneTimeSecret"),
      "The new token; it is shown only once",
    ),
    ...problemResponses,
  },
});

const revokeToken = defineRoute({
  method: "delete",
  path: "/v1/scim/tokens/{id}",
  operationId: "scimTokens.revoke",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const listGroups = defineRoute({
  method: "get",
  path: "/v1/scim/groups",
  operationId: "scimGroups.list",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { query: PageQuery },
  responses: { 200: json(page(ScimGroupView)), ...problemResponses },
});

const createMappingRoute = defineRoute({
  method: "post",
  path: "/v1/scim/groups/{id}/mappings",
  operationId: "scimMappings.create",
  policy: requireCookieSession,
  capability: "auth.sso",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          role: z.enum(GRANT_ROLES).optional(),
          customRoleId: customRoleId.optional(),
          productIds: z.array(productId).min(1).max(100).optional(),
        })
        .openapi("ScimMappingInput", { example: { role: "developer" } }),
    ),
  },
  responses: { 201: json(ScimMapping), ...problemResponses },
});

const deleteMappingRoute = defineRoute({
  method: "delete",
  path: "/v1/scim/mappings/{id}",
  operationId: "scimMappings.delete",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const scimDocument = { content: { [SCIM_MEDIA_TYPE]: { schema: ScimDocumentSchema } } } as const;

const SCIM_ERROR_RESPONSE = "SCIM error";

const scimProblems = Object.fromEntries(
  [400, 401, 403, 404, 409, 413, 415, 429].map((status) => [
    status,
    { description: SCIM_ERROR_RESPONSE, content: { [SCIM_MEDIA_TYPE]: { schema: ScimDocumentSchema } } },
  ]),
);

const scimBody = <T extends z.ZodType>(schema: T) => ({
  body: { content: { [SCIM_MEDIA_TYPE]: { schema } }, required: true },
});

const ok = (description: string) => ({ description, ...scimDocument });

const serviceProviderConfig = defineRoute({
  method: "get",
  path: "/scim/v2/ServiceProviderConfig",
  operationId: "scim.getServiceProviderConfig",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  responses: { 200: ok("What this SCIM service supports"), ...scimProblems },
});

const resourceTypes = defineRoute({
  method: "get",
  path: "/scim/v2/ResourceTypes",
  operationId: "scim.listResourceTypes",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  responses: { 200: ok("The SCIM resource types"), ...scimProblems },
});

const schemas = defineRoute({
  method: "get",
  path: "/scim/v2/Schemas",
  operationId: "scim.listSchemas",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  responses: { 200: ok("The SCIM schemas"), ...scimProblems },
});

const listUsers = defineRoute({
  method: "get",
  path: "/scim/v2/Users",
  operationId: "scim.listUsers",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { query: ScimListQuerySchema },
  responses: { 200: ok("Users"), ...scimProblems },
});

const getUser = defineRoute({
  method: "get",
  path: "/scim/v2/Users/{id}",
  operationId: "scim.getUser",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: ok("User"), ...scimProblems },
});

const createUser = defineRoute({
  method: "post",
  path: "/scim/v2/Users",
  operationId: "scim.createUser",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: scimBody(ScimUserInputSchema),
  responses: { 201: ok("User"), ...scimProblems },
});

const replaceUser = defineRoute({
  method: "put",
  path: "/scim/v2/Users/{id}",
  operationId: "scim.replaceUser",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam, ...scimBody(ScimUserInputSchema) },
  responses: { 200: ok("User"), ...scimProblems },
});

const patchUser = defineRoute({
  method: "patch",
  path: "/scim/v2/Users/{id}",
  operationId: "scim.updateUser",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam, ...scimBody(ScimPatchSchema) },
  responses: { 200: ok("User"), ...scimProblems },
});

const deleteUser = defineRoute({
  method: "delete",
  path: "/scim/v2/Users/{id}",
  operationId: "scim.deleteUser",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 204: { description: "Removed" }, ...scimProblems },
});

const listGroupsScim = defineRoute({
  method: "get",
  path: "/scim/v2/Groups",
  operationId: "scim.listGroups",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { query: ScimGroupListQuerySchema },
  responses: { 200: ok("Groups"), ...scimProblems },
});

const getGroup = defineRoute({
  method: "get",
  path: "/scim/v2/Groups/{id}",
  operationId: "scim.getGroup",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam, query: ScimGroupQuerySchema },
  responses: { 200: ok("Group"), ...scimProblems },
});

const createGroup = defineRoute({
  method: "post",
  path: "/scim/v2/Groups",
  operationId: "scim.createGroup",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: scimBody(ScimGroupInputSchema),
  responses: { 201: ok("Group"), ...scimProblems },
});

const replaceGroup = defineRoute({
  method: "put",
  path: "/scim/v2/Groups/{id}",
  operationId: "scim.replaceGroup",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam, ...scimBody(ScimGroupInputSchema) },
  responses: { 200: ok("Group"), ...scimProblems },
});

const patchGroup = defineRoute({
  method: "patch",
  path: "/scim/v2/Groups/{id}",
  operationId: "scim.updateGroup",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam, ...scimBody(ScimPatchSchema) },
  responses: { 200: ok("Group"), ...scimProblems },
});

const deleteGroup = defineRoute({
  method: "delete",
  path: "/scim/v2/Groups/{id}",
  operationId: "scim.deleteGroup",
  policy: requireScimToken,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 204: { description: "Deleted" }, ...scimProblems },
});

export function registerRoutes(app: App) {
  app.openapi(listTokens, async (c) => c.json(await listScimTokens(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(createToken, async (c) =>
    c.json(await createScimToken(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(revokeToken, async (c) =>
    c.json(await revokeScimToken(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(listGroups, async (c) =>
    c.json(await listScimGroupsForVendor(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(createMappingRoute, async (c) =>
    c.json(await createMapping(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(deleteMappingRoute, async (c) =>
    c.json(await deleteMapping(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );

  const token = (c: { var: { scimToken: ScimPrincipal } }) => c.var.scimToken;
  app.openapi(serviceProviderConfig, (c) =>
    c.json(scimServiceProviderConfig(c.var.deps.config.MARQUEKEY_PUBLIC_URL), 200, SCIM_HEADERS),
  );
  app.openapi(resourceTypes, (c) =>
    c.json(scimResourceTypes(c.var.deps.config.MARQUEKEY_PUBLIC_URL), 200, SCIM_HEADERS),
  );
  app.openapi(schemas, (c) => c.json(scimSchemas(c.var.deps.config.MARQUEKEY_PUBLIC_URL), 200, SCIM_HEADERS));
  app.openapi(listUsers, async (c) =>
    c.json(await listScimUsers(c.var.deps, token(c), c.req.valid("query")), 200, SCIM_HEADERS),
  );
  app.openapi(getUser, async (c) =>
    c.json(await getScimUser(c.var.deps, token(c), c.req.valid("param").id), 200, SCIM_HEADERS),
  );
  app.openapi(createUser, async (c) => {
    const user = await createScimUser(c.var.deps, token(c), c.req.valid("json"));
    return c.json(user, 201, { ...SCIM_HEADERS, location: user.meta.location });
  });
  app.openapi(replaceUser, async (c) =>
    c.json(
      await replaceScimUser(c.var.deps, token(c), c.req.valid("param").id, c.req.valid("json")),
      200,
      SCIM_HEADERS,
    ),
  );
  app.openapi(patchUser, async (c) =>
    c.json(await patchScimUser(c.var.deps, token(c), c.req.valid("param").id, c.req.valid("json")), 200, SCIM_HEADERS),
  );
  app.openapi(deleteUser, async (c) => {
    await deleteScimUser(c.var.deps, token(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
  app.openapi(listGroupsScim, async (c) =>
    c.json(await listScimGroups(c.var.deps, token(c), c.req.valid("query")), 200, SCIM_HEADERS),
  );
  app.openapi(getGroup, async (c) =>
    c.json(await getScimGroup(c.var.deps, token(c), c.req.valid("param").id, c.req.valid("query")), 200, SCIM_HEADERS),
  );
  app.openapi(createGroup, async (c) => {
    const group = await createScimGroup(c.var.deps, token(c), c.req.valid("json"));
    return c.json(group, 201, { ...SCIM_HEADERS, location: group.meta.location });
  });
  app.openapi(replaceGroup, async (c) =>
    c.json(
      await replaceScimGroup(c.var.deps, token(c), c.req.valid("param").id, c.req.valid("json")),
      200,
      SCIM_HEADERS,
    ),
  );
  app.openapi(patchGroup, async (c) =>
    c.json(await patchScimGroup(c.var.deps, token(c), c.req.valid("param").id, c.req.valid("json")), 200, SCIM_HEADERS),
  );
  app.openapi(deleteGroup, async (c) => {
    await deleteScimGroup(c.var.deps, token(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
}
