import { z } from "@hono/zod-openapi";
import { SLUG_PATTERN, VENDOR_STATUSES } from "@marquekey/db/vendors";
import { ROLES } from "@marquekey/platform/roles";
import { currentPrincipal, currentSession, requireCookieSession, requireSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { changeVendorSlug, createVendor, getVendorSlug, listMyVendors } from "./vendors.service.ts";

const MyVendor = z
  .object({
    id: z.string(),
    membershipId: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(VENDOR_STATUSES),
    role: z.enum(ROLES),
    plan: z.string().nullable(),
    blocksNewVendor: z.boolean().openapi({
      description:
        "This vendor holds the one vendor on the Dev plan that the user may own: it is on Dev or its subscription ends at the period end. While one does, creating a vendor answers 409 free_vendor_limit.",
    }),
    isCurrent: z.boolean(),
  })
  .openapi("CloudVendor");

const list = defineRoute({
  method: "get",
  path: "/v1/cloud/vendors",
  operationId: "cloudVendors.list",
  policy: requireSession,
  request: { query: PageQuery },
  responses: { 200: json(page(MyVendor)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/cloud/vendors",
  operationId: "cloudVendors.create",
  policy: requireSession,
  request: body(
    z
      .strictObject({ name: z.string().trim().min(1).max(100) })
      .openapi("CloudVendorInput", { example: { name: "Example Inc" } }),
  ),
  responses: { 200: json(MyVendor), ...problemResponses },
});

const VendorSlug = z
  .object({
    slug: z.string(),
    host: z.string().nullable(),
    previousSlug: z.string().nullable(),
    aliasUntil: z.string().nullable(),
    isEditable: z.boolean(),
    editableUntil: z.string().nullable(),
  })
  .openapi("CloudVendorSlug");

const getSlug = defineRoute({
  method: "get",
  path: "/v1/cloud/vendor/slug",
  operationId: "cloudVendors.getSlug",
  policy: requireCookieSession,
  description:
    "The slug of the vendor, its host, the old slug that still serves as an alias and until when it can change.",
  responses: { 200: json(VendorSlug), ...problemResponses },
});

const changeSlug = defineRoute({
  method: "put",
  path: "/v1/cloud/vendor/slug",
  operationId: "cloudVendors.changeSlug",
  policy: requireCookieSession,
  description:
    "Changes the slug once, in the first cloud.slug.editableDays days. The old slug keeps serving the vendor until the documents signed with its host expire, and nobody else can take it.",
  request: body(
    z
      .strictObject({ slug: z.string().max(63).regex(new RegExp(SLUG_PATTERN)) })
      .openapi("CloudVendorSlugInput", { example: { slug: "example-inc" } }),
  ),
  responses: { 200: json(VendorSlug), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(getSlug, async (c) => c.json(await getVendorSlug(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(changeSlug, async (c) =>
    c.json(await changeVendorSlug(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(list, async (c) => c.json(await listMyVendors(c.var.deps, currentSession(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => c.json(await createVendor(c.var.deps, currentSession(c), c.req.valid("json")), 200));
}
