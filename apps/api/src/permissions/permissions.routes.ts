import { z } from "@hono/zod-openapi";
import { GRANT_ROLES } from "@marquekey/db/enterprise/roles";
import { ROLES } from "@marquekey/platform/roles";
import { requireSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { openApiDocument } from "../infra/openapi.ts";
import { listOperations, listRoles } from "./permissions.service.ts";

const LEVELS = ["full", "test", "read", "none"] as const;
const FIXED_ROLES = ["owner", "admin", "developer", "sales", "support", "viewer"] as const;

const Roles = z
  .object({
    roles: z.array(z.enum(ROLES)),
    permissions: z.array(
      z.object({
        name: z.string(),
        levels: z.object(
          Object.fromEntries(FIXED_ROLES.map((role) => [role, z.enum(LEVELS)])) as Record<
            (typeof FIXED_ROLES)[number],
            z.ZodEnum<{ [K in (typeof LEVELS)[number]]: K }>
          >,
        ),
        isProductLevel: z.boolean(),
      }),
    ),
    scopes: z.array(z.object({ name: z.string(), permission: z.string(), access: z.enum(["read", "write"]) })),
    grantRoles: z.array(z.enum(GRANT_ROLES)),
    grantPresets: z.array(z.object({ role: z.enum(GRANT_ROLES), levels: z.record(z.string(), z.enum(LEVELS)) })),
    operations: z.array(
      z
        .object({
          operationId: z.string(),
          access: z.enum(["read", "write"]),
          writes: z.enum(["live", "mode"]).nullable(),
          permission: z.string().nullable(),
          resellerPermission: z.string().nullable(),
          reseller: z.enum(["no", "yes", "licensed"]),
        })
        .openapi("OperationAccess", {
          description:
            "the rule each vendor operation applies: the permission, whether it reads or writes, whether a write acts in live, and whether a reseller may call it",
        }),
    ),
  })
  .openapi("PermissionsCatalog");

const list = defineRoute({
  method: "get",
  path: "/v1/permissions",
  operationId: "permissions.list",
  policy: requireSession,
  responses: { 200: json(Roles), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, (c) =>
    c.json({ ...listRoles(), operations: listOperations(openApiDocument(app), c.var.authz) }, 200),
  );
}
