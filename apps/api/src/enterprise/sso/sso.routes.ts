import { z } from "@hono/zod-openapi";
import { SSO_CONNECTION_STATUSES } from "@marquekey/db/enterprise/sso";
import { getCookie } from "hono/cookie";
import { currentPrincipal, PUBLIC, requireCookieSession } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../../infra/http.ts";
import { receiveSamlPost, SSO_COOKIE } from "./sso.login.ts";
import { SAML_NAME_ID_FORMATS } from "./sso.saml.ts";
import {
  activateConnection,
  createConnection,
  deleteConnection,
  disableConnection,
  discoverSsoForEmail,
  discoverSsoForVendor,
  getConnection,
  listConnections,
  readConnectionTest,
  samlMetadataOf,
  updateConnection,
} from "./sso.service.ts";

const commonView = {
  id: z.string(),
  name: z.string(),
  status: z.enum(SSO_CONNECTION_STATUSES),
  allowMissingEmailVerified: z.boolean(),
  jitProvisioning: z.boolean(),
  domains: z.array(z.object({ id: z.string(), hostname: z.string(), isVerified: z.boolean() })),
  isTested: z.boolean(),
  lastTestPassedAt: z.string().nullable(),
  identityChangedAt: z.string().nullable(),
  firstActivatedAt: z.string().nullable(),
  createdAt: z.string(),
};

const OidcConnection = z
  .object({
    ...commonView,
    protocol: z.literal("oidc"),
    issuer: z.string(),
    clientId: z.string(),
    scopes: z.array(z.string()),
    emailClaim: z.string(),
    nameClaim: z.string(),
    tenantRestriction: z.object({ hd: z.string().optional(), tid: z.string().optional() }).nullable(),
    mfaAcrValues: z.array(z.string()),
    redirectUrl: z.string(),
  })
  .openapi("SsoOidcConnection");

const SamlConnection = z
  .object({
    ...commonView,
    protocol: z.literal("saml"),
    idpEntityId: z.string(),
    idpSsoUrl: z.string(),
    idpCertificates: z.array(
      z.object({ pem: z.string(), subject: z.string(), fingerprint: z.string(), notAfter: z.string() }),
    ),
    nameIdFormat: z.enum(SAML_NAME_ID_FORMATS),
    emailAttribute: z.string(),
    nameAttribute: z.string(),
    requireMfaContext: z.array(z.string()),
    spEntityId: z.string(),
    spMetadataUrl: z.string(),
    acsUrl: z.string(),
  })
  .openapi("SsoSamlConnection");

const Connection = z.discriminatedUnion("protocol", [OidcConnection, SamlConnection]).openapi("SsoConnection");

const commonFields = {
  name: z.string().trim().min(1).max(100),
  allowMissingEmailVerified: z.boolean(),
  jitProvisioning: z.boolean(),
  domainIds: z.array(z.string().min(1).max(64)).max(50),
};

const oidcFields = {
  ...commonFields,
  issuer: z.string().trim().min(1).max(500),
  clientId: z.string().trim().min(1).max(500),
  clientSecret: z.string().min(1).max(2000),
  scopes: z.array(z.string().min(1).max(200)).min(1).max(20),
  emailClaim: z.string().trim().min(1).max(100),
  nameClaim: z.string().trim().min(1).max(100),
  tenantRestriction: z.strictObject({ hd: z.string().trim().min(1).max(253).optional() }).nullable(),
  mfaAcrValues: z.array(z.string().min(1).max(200)).max(20),
};

const samlFields = {
  ...commonFields,
  idpMetadataXml: z.string().min(1).max(200_000),
  idpMetadataUrl: z.url({ protocol: /^https?$/ }).max(2000),
  idpEntityId: z.string().trim().min(1).max(500),
  idpSsoUrl: z.string().trim().min(1).max(2000),
  idpCertificates: z.array(z.string().min(1).max(20_000)).min(1).max(5),
  nameIdFormat: z.enum(SAML_NAME_ID_FORMATS),
  emailAttribute: z.string().trim().min(1).max(500),
  nameAttribute: z.string().trim().min(1).max(500),
  requireMfaContext: z.array(z.string().trim().min(1).max(500)).max(20),
};

const CreateInput = z
  .strictObject({
    protocol: z.enum(["oidc", "saml"]),
    ...z.object(oidcFields).partial().shape,
    ...z.object(samlFields).partial().shape,
    name: commonFields.name,
  })
  .openapi("SsoConnectionInput", {
    example: {
      protocol: "oidc",
      name: "Okta",
      issuer: "https://example.okta.com",
      clientId: "0oa1example",
      clientSecret: "example-secret",
      domainIds: ["dom_01JB7Q2M4X8Z3D5F6G7H8J9K0M"],
    },
  });

const UpdateInput = z
  .strictObject({
    protocol: z.enum(["oidc", "saml"]),
    ...z.object(oidcFields).partial().shape,
    ...z.object(samlFields).partial().shape,
  })
  .openapi("SsoConnectionChanges", { example: { protocol: "oidc", name: "Okta production" } });

const TestResult = z
  .object({
    passed: z.boolean(),
    error: z.string().nullable(),
    subject: z.string().nullable(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    emailVerified: z.boolean().nullable(),
    idpMfa: z.boolean(),
    emailInDomains: z.boolean(),
    claims: z.record(z.string(), z.unknown()),
    testedAt: z.string(),
  })
  .openapi("SsoTestResult");

const Discovered = z
  .object({ items: z.array(z.object({ connectionId: z.string(), name: z.string() })) })
  .openapi("SsoDiscovery");

const SECRETS = ["clientSecret"];

const list = defineRoute({
  method: "get",
  path: "/v1/sso/connections",
  operationId: "sso.list",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { query: PageQuery },
  responses: { 200: json(page(Connection)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/sso/connections/{id}",
  operationId: "sso.get",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Connection), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/sso/connections",
  operationId: "sso.create",
  policy: requireCookieSession,
  capability: "auth.sso",
  secrets: SECRETS,
  request: body(CreateInput),
  responses: {
    201: json(Connection, "Created in draft; the client secret is never returned"),
    ...problemResponses,
  },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/sso/connections/{id}",
  operationId: "sso.update",
  policy: requireCookieSession,
  capability: "auth.sso",
  secrets: SECRETS,
  request: { params: IdParam, ...body(UpdateInput) },
  responses: { 200: json(Connection), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/sso/connections/{id}",
  operationId: "sso.delete",
  policy: requireCookieSession,
  capability: "auth.sso",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const test = defineRoute({
  method: "post",
  path: "/v1/sso/test-results/{id}",
  operationId: "sso.test",
  policy: requireCookieSession,
  capability: "auth.sso",
  request: { params: IdParam },
  responses: { 200: json(TestResult), ...problemResponses },
});

const activate = defineRoute({
  method: "post",
  path: "/v1/sso/connections/{id}/activate",
  operationId: "sso.activate",
  policy: requireCookieSession,
  capability: "auth.sso",
  request: { params: IdParam },
  responses: { 200: json(Connection), ...problemResponses },
});

const disable = defineRoute({
  method: "post",
  path: "/v1/sso/connections/{id}/disable",
  operationId: "sso.disable",
  policy: requireCookieSession,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Connection), ...problemResponses },
});

const discover = defineRoute({
  method: "get",
  path: "/v1/sso/discovery",
  operationId: "sso.discover",
  policy: PUBLIC,
  capability: "auth.sso",
  whenLocked: "open",
  request: { query: z.object({ email: z.string().max(320).openapi({ example: "someone@marquekey.com" }) }) },
  responses: { 200: json(Discovered), ...problemResponses },
});

const vendorConnections = defineRoute({
  method: "get",
  path: "/v1/sso/vendors/{slug}",
  operationId: "sso.listForVendor",
  policy: PUBLIC,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: z.object({ slug: z.string().min(1).max(100).openapi({ example: "acme" }) }) },
  responses: { 200: json(Discovered), ...problemResponses },
});

const samlMetadata = defineRoute({
  method: "get",
  path: "/v1/sso/saml/{id}/metadata",
  operationId: "sso.samlMetadata",
  policy: PUBLIC,
  capability: "auth.sso",
  whenLocked: "open",
  request: { params: IdParam },
  responses: {
    200: {
      description: "SAML metadata of the service provider",
      content: { "application/samlmetadata+xml": { schema: z.string() } },
    },
    ...problemResponses,
  },
});

const samlAcs = defineRoute({
  method: "post",
  path: "/v1/sso/saml/{id}/acs",
  operationId: "sso.samlAcs",
  policy: PUBLIC,
  capability: "auth.sso",
  whenLocked: "open",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/x-www-form-urlencoded": {
          schema: z
            .strictObject({ SAMLResponse: z.string().min(1).max(500_000), RelayState: z.string().min(1).max(200) })
            .openapi("SsoSamlPost"),
        },
      },
      required: true,
    },
  },
  responses: { 303: { description: "To the end of the sign-in, or to the SSO error page" }, ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listConnections(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createConnection(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(await updateConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await deleteConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(test, async (c) =>
    c.json(await readConnectionTest(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(activate, async (c) =>
    c.json(await activateConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(disable, async (c) =>
    c.json(await disableConnection(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(discover, async (c) =>
    c.json(await discoverSsoForEmail(c.var.deps, { email: c.req.valid("query").email, ip: c.var.clientIp }), 200),
  );
  app.openapi(vendorConnections, async (c) =>
    c.json(await discoverSsoForVendor(c.var.deps, { slug: c.req.valid("param").slug, ip: c.var.clientIp }), 200),
  );
  app.openapi(samlMetadata, async (c) =>
    c.body(await samlMetadataOf(c.var.deps, c.req.valid("param").id), 200, {
      "content-type": "application/samlmetadata+xml",
    }),
  );
  app.openapi(samlAcs, async (c) => {
    const form = c.req.valid("form");
    const location = await receiveSamlPost(c.var.deps, {
      connectionId: c.req.valid("param").id,
      samlResponse: form.SAMLResponse,
      relayState: form.RelayState,
      binding: getCookie(c, SSO_COOKIE) ?? null,
      ip: c.var.clientIp,
    });
    return c.redirect(location, 303);
  });
}
