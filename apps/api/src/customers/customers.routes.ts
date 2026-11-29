import { z } from "@hono/zod-openapi";
import { LOCALE_CODES } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  addContact,
  createCustomer,
  deleteContact,
  deleteCustomer,
  getCustomer,
  listContacts,
  listCustomers,
  setCustomerArchived,
  updateCustomer,
} from "./customers.service.ts";

const Contact = z
  .object({
    id: z.string(),
    customerId: z.string(),
    email: z.string(),
    name: z.string().nullable(),
    locale: z.string(),
    portalRole: z.enum(["viewer", "manager"]),
    createdAt: z.string(),
  })
  .openapi("Contact");

const ContactInput = z
  .strictObject({
    email: z.email().max(320),
    name: z.string().trim().min(1).max(120).optional(),
    locale: z.enum(LOCALE_CODES).optional(),
  })
  .openapi("ContactInput", { example: { email: "ops@marquekey.com", name: "Ops" } });

const Customer = z
  .object({
    id: z.string(),
    name: z.string(),
    resellerId: z.string().nullable(),
    externalRef: z.string().nullable(),
    notes: z.string().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Customer");

const CustomerDetail = Customer.extend({ contacts: z.array(Contact) }).openapi("CustomerDetail");

const fields = {
  name: z.string().trim().min(1).max(200),
  externalRef: z.string().trim().min(1).max(200),
  notes: z.string().max(5_000),
};

const list = defineRoute({
  method: "get",
  path: "/v1/customers",
  operationId: "customers.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({ q: z.string().max(200).optional(), archived: z.enum(["include", "only"]).optional() }),
  },
  responses: { 200: json(page(Customer)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/customers",
  operationId: "customers.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        name: fields.name,
        externalRef: fields.externalRef.nullable().optional(),
        notes: fields.notes.nullable().optional(),
        contacts: z.array(ContactInput).max(500).default([]),
      })
      .openapi("CustomerInput", { example: { name: "Globex", contacts: [{ email: "ops@globex.test" }] } }),
  ),
  responses: { 201: json(CustomerDetail), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/customers/{id}",
  operationId: "customers.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(CustomerDetail), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/customers/{id}",
  operationId: "customers.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: fields.name.optional(),
          externalRef: fields.externalRef.nullable().optional(),
          notes: fields.notes.nullable().optional(),
        })
        .openapi("CustomerPatch"),
    ),
  },
  responses: { 200: json(Customer), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/customers/{id}",
  operationId: "customers.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 204: { description: "Deleted" }, ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/customers/{id}/archive",
  operationId: "customers.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Customer), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/customers/{id}/unarchive",
  operationId: "customers.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Customer), ...problemResponses },
});

const contactsList = defineRoute({
  method: "get",
  path: "/v1/customers/{id}/contacts",
  operationId: "contacts.list",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(page(Contact)), ...problemResponses },
});

const contactsCreate = defineRoute({
  method: "post",
  path: "/v1/customers/{id}/contacts",
  operationId: "contacts.create",
  policy: requireCredential,
  request: { params: IdParam, ...body(ContactInput) },
  responses: { 201: json(Contact), ...problemResponses },
});

const contactsDelete = defineRoute({
  method: "delete",
  path: "/v1/contacts/{id}",
  operationId: "contacts.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 204: { description: "Deleted" }, ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listCustomers(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createCustomer(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(get, async (c) =>
    c.json(await getCustomer(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(await updateCustomer(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    await deleteCustomer(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
  app.openapi(archive, async (c) =>
    c.json(await setCustomerArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setCustomerArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
  app.openapi(contactsList, async (c) =>
    c.json(await listContacts(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(contactsCreate, async (c) =>
    c.json(await addContact(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(contactsDelete, async (c) => {
    await deleteContact(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
}
