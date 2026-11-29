import { randomUUID } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { type SQL, sql } from "drizzle-orm";
import type { AuthzMatrix } from "../../authz.registry.ts";
import { type Policy, requireCredential } from "../../authz.ts";
import type { App, Principal } from "../../context.ts";
import { AppError } from "../../errors.ts";
import { body, defineRoute, IdParam, idSchema, json, problemResponses } from "../../http.ts";
import { PLAIN_DETAIL } from "../../i18n.ts";
import type { RouteModule } from "../../routes.registry.ts";

export const EXAMPLE_TABLES = `
create table example_vendors (id text primary key);
create table example_products (
  id text primary key,
  vendor_id text not null references example_vendors (id),
  unique (vendor_id, id)
);
create table widgets (
  id text primary key,
  vendor_id text not null,
  product_id text not null,
  mode text not null,
  reseller_id text,
  name text not null,
  unique (vendor_id, mode, id),
  foreign key (vendor_id, product_id) references example_products (vendor_id, id)
);
create table example_customers (
  id text primary key,
  vendor_id text not null references example_vendors (id),
  mode text not null,
  reseller_id text,
  archived boolean not null default false,
  unique (vendor_id, mode, id)
);
create table example_licenses (
  id text primary key,
  vendor_id text not null,
  mode text not null,
  reseller_id text,
  customer_id text not null,
  foreign key (vendor_id, mode, customer_id) references example_customers (vendor_id, mode, id)
);
create table widget_bundles (
  id text primary key,
  vendor_id text not null,
  mode text not null,
  widget_ids text[] not null
);
create table widget_notes (
  id text primary key,
  vendor_id text not null,
  mode text not null,
  widget_id text not null,
  foreign key (vendor_id, mode, widget_id) references widgets (vendor_id, mode, id)
);
`;

const READ_ROW = { permission: "events:read", scope: "events:read", reseller: true } as const;
const WRITE_ROW = { ...READ_ROW, writes: "mode" } as const;

export const EXAMPLE_AUTHZ: AuthzMatrix = {
  "widgets.list": READ_ROW,
  "widgetSearch.list": READ_ROW,
  "guardedWidgets.get": READ_ROW,
  "widgets.get": READ_ROW,
  "widgetViews.get": READ_ROW,
  "widgets.delete": WRITE_ROW,
  "widgets.retry": WRITE_ROW,
  "productWidgets.get": READ_ROW,
  "licenses.create": WRITE_ROW,
  "widgetNotes.create": WRITE_ROW,
  "widgetLinks.create": WRITE_ROW,
  "widgetBundles.create": WRITE_ROW,
  "widgetPairs.create": WRITE_ROW,
};

type Skip = "vendor" | "mode" | "reseller" | "everything";

const Widget = z.object({ id: z.string(), name: z.string() }).openapi("ExampleWidget");
const Created = z.object({ id: z.string() }).openapi("ExampleCreated");

const missing = (what = "not found") => new AppError("not_found", PLAIN_DETAIL, { detail: what });

function tenant(p: Pick<Principal, "vendorId" | "mode" | "resellerId">, skip?: Skip): SQL {
  const clauses = [
    skip === "vendor" ? undefined : sql`vendor_id = ${p.vendorId}`,
    skip === "mode" ? undefined : sql`mode = ${p.mode}`,
    skip === "reseller" ? undefined : sql`(${p.resellerId}::text is null or reseller_id = ${p.resellerId})`,
  ].filter((clause): clause is SQL => clause !== undefined && skip !== "everything");
  return clauses.length > 0 ? sql.join(clauses, sql` and `) : sql`true`;
}

export function widgetsRoutes(
  options: { skip?: Skip; foreign?: "forbidden" | "detail"; deleteAnswers404?: boolean } = {},
): RouteModule {
  const list = defineRoute({
    method: "get",
    path: "/v1/widgets",
    operationId: "widgets.list",
    policy: requireCredential,
    request: { query: z.object({ productId: idSchema().optional() }) },
    responses: { 200: json(z.object({ data: z.array(Widget) })), ...problemResponses },
  });
  const read = defineRoute({
    method: "get",
    path: "/v1/widgets/{id}",
    operationId: "widgets.get",
    policy: requireCredential,
    request: { params: IdParam },
    responses: { 200: json(Widget), ...problemResponses },
  });
  const remove = defineRoute({
    method: "delete",
    path: "/v1/widgets/{id}",
    operationId: "widgets.delete",
    policy: requireCredential,
    request: { params: IdParam },
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "widgets/widgets.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(list, async (c) => {
        const productId = c.req.valid("query").productId ?? null;
        const rows = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where ${tenant(c.var.principal, options.skip)}
            and (${productId}::text is null or product_id = ${productId}) order by id`,
        );
        return c.json({ data: [...rows] }, 200);
      });
      app.openapi(read, async (c) => {
        const id = c.req.valid("param").id;
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${id} and ${tenant(c.var.principal, options.skip)}`,
        );
        if (row) {
          return c.json(row, 200);
        }
        const [elsewhere] = await c.var.deps.db.execute(sql`select 1 from widgets where id = ${id}`);
        if (elsewhere && options.foreign === "forbidden") {
          throw new AppError("forbidden", PLAIN_DETAIL, { detail: "not yours" });
        }
        throw missing(elsewhere && options.foreign === "detail" ? "belongs to another vendor" : "not found");
      });
      app.openapi(remove, async (c) => {
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`delete from widgets where id = ${c.req.valid("param").id} and ${tenant(c.var.principal, options.skip)}
            returning id, name`,
        );
        if (!row || options.deleteAnswers404) {
          throw missing();
        }
        return c.json(row, 200);
      });
    },
  };
}

export function retriesRoutes(options: { checksTenant?: boolean } = {}): RouteModule {
  const retry = defineRoute({
    method: "post",
    path: "/v1/widgets/{id}/retry",
    operationId: "widgets.retry",
    policy: requireCredential,
    idempotent: "required",
    request: { params: IdParam },
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "widgets/widget-retries.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(retry, async (c) => {
        const skip = options.checksTenant === false ? "everything" : undefined;
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${c.req.valid("param").id} and ${tenant(c.var.principal, skip)}`,
        );
        if (!row) {
          throw missing();
        }
        return c.json(row, 200);
      });
    },
  };
}

export function searchRoutes(options: { leaks?: "widget" | "both" } = {}): RouteModule {
  const list = defineRoute({
    method: "get",
    path: "/v1/widget-search",
    operationId: "widgetSearch.list",
    policy: requireCredential,
    request: { query: z.object({ productId: idSchema().optional(), widgetId: idSchema().optional() }) },
    responses: { 200: json(z.object({ data: z.array(Widget) })), ...problemResponses },
  });
  return {
    file: "widgets/widget-search.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(list, async (c) => {
        const { productId = null, widgetId = null } = c.req.valid("query");
        const isLeaky =
          (options.leaks === "widget" && widgetId !== null) ||
          (options.leaks === "both" && widgetId !== null && productId !== null);
        const rows = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where ${isLeaky ? sql`true` : tenant(c.var.principal)}
            and (${productId}::text is null or product_id = ${productId})
            and (${widgetId}::text is null or id = ${widgetId}) order by id`,
        );
        return c.json({ data: [...rows] }, 200);
      });
    },
  };
}

export function warmingPolicy(rejections: number): Policy {
  let calls = 0;
  return {
    name: requireCredential.name,
    scope: requireCredential.scope,
    middleware: async (c, next) => {
      calls += 1;
      if (calls <= rejections) {
        throw new AppError("forbidden", PLAIN_DETAIL, { detail: "warming up" });
      }
      await requireCredential.middleware(c, next);
    },
  };
}

export const WIDGET_VIEWS = ["full", "short", "names", "ids"] as const;

export function viewsRoutes(
  options: { leaksIn?: (typeof WIDGET_VIEWS)[number]; slot?: "widgetId" | "productId" } = {},
): RouteModule {
  const slot = options.slot ?? "widgetId";
  const read = defineRoute({
    method: "get",
    path: "/v1/widget-views/{view}",
    operationId: "widgetViews.get",
    policy: requireCredential,
    request: {
      params: z.object({ view: z.enum(WIDGET_VIEWS).openapi({ example: "full" }) }),
      query: z.object({ [slot]: idSchema() }),
    },
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "widgets/widget-views.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(read, async (c) => {
        const skip = c.req.valid("param").view === options.leaksIn ? "vendor" : undefined;
        const id = (c.req.valid("query") as Record<string, string>)[slot];
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${id} and ${tenant(c.var.principal, skip)}`,
        );
        if (!row) {
          throw missing();
        }
        return c.json(row, 200);
      });
    },
  };
}

export function guardedRoutes(policy: Policy): RouteModule {
  const read = defineRoute({
    method: "get",
    path: "/v1/guarded-widgets/{id}",
    operationId: "guardedWidgets.get",
    policy,
    request: { params: IdParam },
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "widgets/guarded-widgets.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(read, async (c) => {
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${c.req.valid("param").id}`,
        );
        if (!row) {
          throw missing();
        }
        return c.json(row, 200);
      });
    },
  };
}

export function nestedRoutes(options: { checksOnlyProduct?: boolean } = {}): RouteModule {
  const read = defineRoute({
    method: "get",
    path: "/v1/products/{productId}/widgets/{id}",
    operationId: "productWidgets.get",
    policy: requireCredential,
    request: { params: z.object({ productId: idSchema(), id: idSchema() }) },
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "product-widgets/product-widgets.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(read, async (c) => {
        const { productId, id } = c.req.valid("param");
        const p = c.var.principal;
        const [product] = await c.var.deps.db.execute(
          sql`select 1 from example_products where id = ${productId} and vendor_id = ${p.vendorId}`,
        );
        if (!product) {
          throw missing();
        }
        const scope = options.checksOnlyProduct ? sql`true` : tenant(p);
        const [row] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${id} and product_id = ${productId} and ${scope}`,
        );
        if (!row && options.checksOnlyProduct) {
          const [any] = await c.var.deps.db.execute<{ id: string; name: string }>(
            sql`select id, name from widgets where id = ${id}`,
          );
          if (any) {
            return c.json(any, 200);
          }
        }
        if (!row) {
          throw missing();
        }
        return c.json(row, 200);
      });
    },
  };
}

export function licensesRoutes(options: { ignoresReseller?: boolean } = {}): RouteModule {
  const create = defineRoute({
    method: "post",
    path: "/v1/licenses",
    operationId: "licenses.create",
    policy: requireCredential,
    request: body(z.strictObject({ customerId: idSchema() }).openapi("ExampleLicenseCreate")),
    responses: { 201: json(Created), ...problemResponses },
  });
  return {
    file: "licenses/licenses.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(create, async (c) => {
        const p = c.var.principal;
        const sameReseller = options.ignoresReseller
          ? sql`true`
          : sql`reseller_id is not distinct from ${p.resellerId}::text`;
        const [customer] = await c.var.deps.db.execute(
          sql`select 1 from example_customers where id = ${c.req.valid("json").customerId} and ${tenant(p)} and ${sameReseller}`,
        );
        if (!customer) {
          throw missing();
        }
        const id = randomUUID();
        await c.var.deps.db.execute(
          sql`insert into example_licenses (id, vendor_id, mode, reseller_id, customer_id)
            values (${id}, ${p.vendorId}, ${p.mode}, ${p.resellerId}, ${c.req.valid("json").customerId})`,
        );
        return c.json({ id }, 201);
      });
    },
  };
}

const NoteCreate = z.strictObject({ widgetId: idSchema() }).openapi("ExampleNoteCreate");

const SecretNoteCreate = z
  .strictObject({ widgetId: idSchema(), secrets: z.strictObject({ accessKeyId: z.string(), token: z.string() }) })
  .openapi("ExampleSecretNoteCreate", { example: { secrets: { accessKeyId: "AKIAEXAMPLE", token: "example" } } });

export function notesRoutes(options: { checksWidget?: boolean; withSecrets?: boolean } = {}): RouteModule {
  const create = defineRoute({
    method: "post",
    path: "/v1/widget-notes",
    operationId: "widgetNotes.create",
    policy: requireCredential,
    ...(options.withSecrets ? { secrets: ["token"] } : {}),
    request: body(options.withSecrets ? SecretNoteCreate : NoteCreate),
    responses: { 201: json(Created), ...problemResponses },
  });
  return {
    file: "widget-notes/widget-notes.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(create, async (c) => {
        const p = c.var.principal;
        const { widgetId } = c.req.valid("json");
        if (options.checksWidget !== false) {
          const [widget] = await c.var.deps.db.execute(
            sql`select 1 from widgets where id = ${widgetId} and ${tenant(p)}`,
          );
          if (!widget) {
            throw missing();
          }
        }
        const id = randomUUID();
        await c.var.deps.db.execute(
          sql`insert into widget_notes (id, vendor_id, mode, widget_id) values (${id}, ${p.vendorId}, ${p.mode}, ${widgetId})`,
        );
        return c.json({ id }, 201);
      });
    },
  };
}

export function linksRoutes(options: { filters?: boolean } = {}): RouteModule {
  const create = defineRoute({
    method: "post",
    path: "/v1/widget-links",
    operationId: "widgetLinks.create",
    policy: requireCredential,
    request: body(z.strictObject({ widgetId: idSchema() }).openapi("ExampleLinkCreate")),
    responses: { 202: json(z.object({})), ...problemResponses },
  });
  return {
    file: "widget-links/widget-links.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(create, async (c) => {
        const scope = options.filters === false ? sql`true` : tenant(c.var.principal);
        const [widget] = await c.var.deps.db.execute<{ product_id: string }>(
          sql`select product_id from widgets where id = ${c.req.valid("json").widgetId} and ${scope}`,
        );
        c.header("location", widget ? `/v1/products/${widget.product_id}` : "/v1/products");
        return c.json({}, 202);
      });
    },
  };
}

export function bundlesRoutes(options: { checksWidgets?: boolean | "any"; minimum?: number } = {}): RouteModule {
  const create = defineRoute({
    method: "post",
    path: "/v1/widget-bundles",
    operationId: "widgetBundles.create",
    policy: requireCredential,
    request: body(
      z.strictObject({ widgetIds: z.array(idSchema()).min(options.minimum ?? 1) }).openapi("ExampleBundleCreate"),
    ),
    responses: { 201: json(Created), ...problemResponses },
  });
  return {
    file: "widget-bundles/widget-bundles.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(create, async (c) => {
        const p = c.var.principal;
        const { widgetIds } = c.req.valid("json");
        const ids = sql`string_to_array(${widgetIds.join(",")}, ',')`;
        if (options.checksWidgets !== false) {
          const found = await c.var.deps.db.execute(sql`select 1 from widgets where id = any(${ids}) and ${tenant(p)}`);
          const isMissing =
            options.checksWidgets === "any" ? found.length === 0 : found.length !== new Set(widgetIds).size;
          if (isMissing) {
            throw missing();
          }
        }
        const id = randomUUID();
        await c.var.deps.db.execute(
          sql`insert into widget_bundles (id, vendor_id, mode, widget_ids) values (${id}, ${p.vendorId}, ${p.mode}, ${ids})`,
        );
        return c.json({ id }, 201);
      });
    },
  };
}

export function pairsRoutes(
  options: { checksWidget?: boolean; archivesCustomer?: boolean; rejectsResellerCustomers?: boolean } = {},
): RouteModule {
  const create = defineRoute({
    method: "post",
    path: "/v1/widget-pairs",
    operationId: "widgetPairs.create",
    policy: requireCredential,
    request: body(z.strictObject({ customerId: idSchema(), widgetId: idSchema() }).openapi("ExamplePairCreate")),
    responses: { 200: json(Widget), ...problemResponses },
  });
  return {
    file: "widget-pairs/widget-pairs.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(create, async (c) => {
        const p = c.var.principal;
        const { customerId, widgetId } = c.req.valid("json");
        const [customer] = await c.var.deps.db.execute<{ reseller_id: string | null }>(
          sql`select reseller_id from example_customers where id = ${customerId} and not archived and ${tenant(p)}`,
        );
        if (!customer) {
          throw missing();
        }
        if (options.rejectsResellerCustomers && customer.reseller_id !== null) {
          throw new AppError("forbidden", PLAIN_DETAIL, { detail: "customers of a reseller cannot be paired" });
        }
        if (options.archivesCustomer) {
          await c.var.deps.db.execute(sql`update example_customers set archived = true where id = ${customerId}`);
        }
        const scope = options.checksWidget === false ? sql`true` : tenant(p);
        const [widget] = await c.var.deps.db.execute<{ id: string; name: string }>(
          sql`select id, name from widgets where id = ${widgetId} and ${scope}`,
        );
        if (!widget) {
          throw missing();
        }
        return c.json(widget, 200);
      });
    },
  };
}
