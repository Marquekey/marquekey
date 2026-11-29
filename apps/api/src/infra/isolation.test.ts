import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { z } from "@hono/zod-openapi";
import { liveOrTestSchema, type Mode } from "@marquekey/contracts/primitives";
import { stripeConnections } from "@marquekey/db/stripe";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { type CustomerRow, makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makePlan, makePlanEntitlement } from "@marquekey/db/testing/plans.factory";
import {
  makeProduct,
  makeProductFeature,
  makeProductHost,
  makeProductLimit,
  makeProductMetadataSchema,
} from "@marquekey/db/testing/products.factory";
import { makeProviderMapping, type PaymentProviderRow } from "@marquekey/db/testing/providers.factory";
import {
  ensureResellerMember,
  makeReseller,
  makeResellerIssuer,
  type ResellerRow,
} from "@marquekey/db/testing/resellers.factory";
import { seedProduct, seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makePlanStoreTerms, makePrice, makeStorePlan } from "@marquekey/db/testing/store-pricing.factory";
import { makeStoreSettings } from "@marquekey/db/testing/store-settings.factory";
import { makeStoreCustomer, makeStoreSession } from "@marquekey/db/testing/store-users.factory";
import { makeTrial } from "@marquekey/db/testing/trials.factory";
import { makeUsagePeriod } from "@marquekey/db/testing/usage.factory";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import { hashSecret } from "@marquekey/platform/secrets";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Context, MiddlewareHandler } from "hono";
import { HonoRequest } from "hono/request";
import { withSigner } from "../activations/activations.isolation.ts";
import { seedReleases, UPLOAD_PROBE } from "../artifacts/artifacts.isolation.ts";
import { sessionCookieName, storeSessionCookie } from "../store-accounts/store-accounts.session.ts";
import { AUTHZ_MATRIX, type AuthzMatrix } from "./authz.registry.ts";
import { type Policy, type PolicyScope, PUBLIC } from "./authz.ts";
import type { App, AppEnv } from "./context.ts";
import { AppError } from "./errors.ts";
import { STORE_MODE_HEADER } from "./host-routing.ts";
import { defineRoute, ID_EXTENSION, IdParam, json, problemResponses } from "./http.ts";
import { PLAIN_DETAIL } from "./i18n.ts";
import { IDEMPOTENCY_HEADER } from "./idempotency.ts";
import { seed as seedInfra } from "./infra.isolation.ts";
import { ALL_POLICIES } from "./policies.registry.ts";
import { ROUTE_MODULES, type RouteModule } from "./routes.registry.ts";
import {
  bundlesRoutes,
  EXAMPLE_AUTHZ,
  EXAMPLE_TABLES,
  guardedRoutes,
  licensesRoutes,
  linksRoutes,
  nestedRoutes,
  notesRoutes,
  pairsRoutes,
  retriesRoutes,
  searchRoutes,
  viewsRoutes,
  WIDGET_VIEWS,
  warmingPolicy,
  widgetsRoutes,
} from "./testdata/isolation/example.routes.ts";
import { customerFactory } from "./testdata/isolation/testing/example.factory.ts";
import {
  discoverIsolationSeeds,
  type Harness,
  type IsolationSeed,
  type PreparedPrincipal,
  type RouteClient,
  runIsolationSeeds,
  type TestPrincipal,
  type TestResponse,
  useHarnesses,
} from "./testing.ts";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const ID_VALUE = /^[a-z]+_[0-9A-Za-z]+$/;
const WEBAUTHN_CREDENTIAL = ["rawId", "response"];
const RETENTION_SETTING = "marquekey.retention";
const REPLICATION_ROLE_SETTING = "session_replication_role";
const UNSET = Symbol("unset");
const WORKERS = Math.min(32, availableParallelism() * 3);
const BATCH = 16;
const TIMEOUT_SECONDS = Number(process.env.MARQUEKEY_ISOLATION_TIMEOUT_SECONDS ?? 300);
if (!Number.isInteger(TIMEOUT_SECONDS) || TIMEOUT_SECONDS < 1) {
  throw new Error("MARQUEKEY_ISOLATION_TIMEOUT_SECONDS must be a positive whole number of seconds");
}
const FEATURE_TIMEOUT = TIMEOUT_SECONDS * 1000;
const TEST_TIMEOUT = Math.max(60_000, FEATURE_TIMEOUT / 2);

type Row = Record<string, unknown>;
type Value = string | typeof UNSET | readonly string[];

interface SchemaNode {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  required?: string[];
  example?: unknown;
  enum?: string[];
  anyOf?: SchemaNode[];
  [ID_EXTENSION]?: unknown;
}

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  example?: unknown;
  schema?: SchemaNode;
}

interface Operation {
  operationId?: string;
  "x-auth-policy"?: string;
  parameters?: Parameter[];
  requestBody?: { content?: Record<string, { schema?: SchemaNode }> };
}

interface Document {
  paths?: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  components?: { schemas?: Record<string, SchemaNode> };
}

interface Slot {
  kind: "path" | "query" | "body";
  name: string;
  isSlug?: boolean;
  choices?: string[];
  at: string[];
  isArray: boolean;
  isOptional: boolean;
  example?: unknown;
}

interface Route {
  where: string;
  method: string;
  path: string;
  scope: PolicyScope;
  slots: Slot[];
  body: unknown;
  isFullProduct: boolean;
  requiresIdempotencyKey: boolean;
}

interface Stored {
  table: string;
  row: Row;
  text: string;
}

type Table = {
  name: string;
  hasTenant: boolean;
};

interface Trace {
  policies: ReadonlySet<unknown>;
  handled: number;
  policyRan: boolean;
  policyPassed: boolean;
  policyReadRequest: boolean;
}

interface Worker {
  harness: Harness;
  slugs: ReadonlyMap<string, string>;
  client: RouteClient;
  tables: Table[];
  baseline: Map<string, string>;
  rows: readonly Stored[];
  links: readonly string[];
  trace: Trace;
  signal: AbortSignal;
}

interface Sent {
  response: TestResponse;
  handled: number;
  isRejectedByPolicy: boolean;
}

interface Link {
  child: string;
  parent: string;
  columns: string[];
  refs: string[];
}

interface Seeded {
  tables: Table[];
  rows: Stored[];
  probed: ReadonlySet<string>;
  catalog: Catalog;
  prepared: ReadonlyMap<TestPrincipal, PreparedPrincipal>;
  dump: string;
  visits: Actor[];
}

interface Outcome {
  failures: string[];
  leftovers: string[];
  isReached: boolean;
  isReachedWithSlotTable?: boolean;
  handled: number;
  isRejectedAtStart: boolean;
}

interface Options {
  actors?: readonly Actor[];
  authz?: AuthzMatrix;
  fullProduct?: Readonly<Record<string, string>>;
  policies?: readonly Policy[];
  probed?: ReadonlySet<string>;
}

interface Run {
  controller: AbortController;
  done: Promise<unknown>;
}

interface Group {
  route: Route;
  notCovered?: string;
  untrimmed?: string;
}

interface Job {
  group: number;
  batch: number;
  run: (worker: Worker) => Promise<Outcome>;
}

interface Visit {
  host: string;
  productId: string;
  token: string;
}

interface Actor {
  label: string;
  principal: TestPrincipal;
  writesOnlyTestData?: boolean;
  visit?: Visit;
}

const ENVIRONMENT_ROUTES = new Set(["PATCH /v1/environments/{slug}", "POST /v1/environments/{slug}/archive"]);

const RESELLER_ROUTES = new Set(["GET /v1/reseller-catalog"]);

const PROOF_ROUTES = new Set([
  "POST /v1/sessions/reauthenticate",
  "POST /v1/sessions/second-factor",
  "DELETE /v1/test-data",
  "POST /v1/products/{id}/modes/live/activate",
  "POST /v1/products/{id}/modes/{mode}/root/import",
  "POST /v1/products/{id}/modes/{mode}/root/chain",
  "POST /v1/products/restore",
  "POST /v1/products/import-package",
  "POST /v1/resellers/{id}/csr",
  "POST /v1/resellers/{id}/emission-reports",
  "POST /v1/resellers/{id}/emission-reports/pull",
  "POST /v1/issuers/{kid}/certificate",
  "POST /v1/resellers/{id}/issuers/{kid}/certificate",
  "POST /v1/products/{id}/modes/{mode}/revocations",
  "POST /v1/licenses/{id}/offline-activations",
  "POST /v1/activations/{id}/offline-refresh",
  "POST /v1/activations/{id}/offline-deactivations",
  "GET /v1/capabilities",
  "GET /v1/stripe/connect/start",
  "POST /v1/cli-logins/lookup",
  "POST /v1/cli-logins/approve",
  "POST /v1/cli-logins/deny",
  "DELETE /v1/credentials/current",
  "POST /v1/credentials/current/reauth-requests",
  "GET /v1/cli-logins/{id}",
  "POST /v1/cli-logins/{id}/confirm",
  "POST /v1/cli-logins/{id}/deny",
  "POST /v1/brands",
  "POST /v1/sso/connections",
  "POST /v1/kms-keys",
  "POST /v1/kms-keys/{id}/rotate-issuer",
  "POST /v1/kms-keys/{id}/reseller-issuer",
  "POST /v1/kms-keys/{id}/distribution-issuer",
  "POST /v1/kms-keys/{id}/root",
  "POST /v1/dev/simulator/runs",
  "GET /v1/cloud/exports/{id}/download",
  "POST /v1/cloud/imports/{id}/apply",
]);

const MULTIPART_ROUTES: Readonly<Record<string, string>> = {
  "POST /v1/cloud/imports":
    "uploads a file as multipart/form-data and takes no id; the JSON probes never pass its validation; cloud-data.test.ts covers it",
  "POST /v1/sso/saml/{id}/acs":
    "the identity provider posts it as application/x-www-form-urlencoded; the JSON probes never pass its validation; sso.saml.test.ts covers it",
};

const SCIM_TOKEN_REASON =
  "the identity provider sends it with a mk_scim_ token that no actor holds; the cross-vendor attacks with the token of another vendor are in scim.test.ts";

const SCIM_TOKEN_ROUTES: Readonly<Record<string, string>> = Object.fromEntries(
  [
    "GET /scim/v2/ServiceProviderConfig",
    "GET /scim/v2/ResourceTypes",
    "GET /scim/v2/Schemas",
    "GET /scim/v2/Users",
    "POST /scim/v2/Users",
    "GET /scim/v2/Users/{id}",
    "PUT /scim/v2/Users/{id}",
    "PATCH /scim/v2/Users/{id}",
    "DELETE /scim/v2/Users/{id}",
    "GET /scim/v2/Groups",
    "POST /scim/v2/Groups",
    "GET /scim/v2/Groups/{id}",
    "PUT /scim/v2/Groups/{id}",
    "PATCH /scim/v2/Groups/{id}",
    "DELETE /scim/v2/Groups/{id}",
  ].map((where) => [where, SCIM_TOKEN_REASON]),
);

const TOKEN_ROUTES: Readonly<Record<string, string>> = {
  ...SCIM_TOKEN_ROUTES,
  "GET /v1/reseller-exchange/certificate":
    "the server of a reseller sends it with its mk_rsx_ exchange token, which no actor holds; resellers.server.test.ts covers a valid, a regenerated and a wrong token",
};

const CREATES_PRODUCT = new Set([
  "POST /v1/products",
  "POST /v1/products/import-package",
  "POST /v1/onboarding/steps/{step}",
  "POST /v1/onboarding/skip/{step}",
]);

const UNREACHED_VISIT_ROUTES: Readonly<Record<string, string>> = {
  "GET /v1/store/pay/{token}": "the token of a payment link is a secret that only its email carries",
  "POST /v1/store/pay/{token}": "the token of a payment link is a secret that only its email carries",
  "GET /v1/portal/activation-links/{code}": "the code of an activation link is a secret shown once to its creator",
  "POST /v1/store/auth/magic-link/verify": "the token of a magic link is a secret that only its email carries",
  "POST /v1/store/{slug}/trial-requests/lookup":
    "the id of a trial request is a secret that only the URL the instance opens carries; trials.requests.test covers another store and an unknown id",
  "POST /v1/portal/resellers/{id}/certificate-request":
    "needs an issuer-request+jwt signed by the server of the reseller, which no probe carries; resellers.plans.test covers the upload and a foreign buyer",
  "POST /v1/store/orders/{id}/activation-links":
    "only a paid order placed from an instance gives a link and the orders of the visit are not; activation-links.test covers the buyer, another contact, another buyer and another store",
  "POST /v1/store/{slug}/checkout":
    "the anchors take the first customer of the vendor, which the store customer of the visit does not belong to; orders.test covers a checkout that goes through",
};

const BEFORE_OWN_ROWS = new Set([
  "not_found",
  "invalid_request",
  "invalid_token",
  "forbidden",
  "store_disabled",
  "domain_not_verified",
  "rate_limited",
]);

function isVisitReached({ status, json }: TestResponse): boolean {
  const code = (json as { code?: unknown } | null)?.code;
  return status < 400 || (status < 500 && typeof code === "string" && !BEFORE_OWN_ROWS.has(code));
}

const SESSION_TARGETS = ["/v1/store/me", "/v1/portal/licenses"];

const LEAKY_ORDER = "GET /v1/store/leak/orders/{id}";
const LEAKY_ORDER_OPERATION = "leakyStore.order";

type Visitor = Actor & { visit: Visit };

async function crossedSessionFailures(worker: Worker, own: Visitor, other: Visitor): Promise<string[]> {
  const crossed = visitCookie(worker, other.principal, other.visit.token);
  const [ownName = ""] = visitCookie(worker, own.principal, "").split("=");
  const [otherName = "", value = ""] = crossed.split("=");
  const found: string[] = [];
  for (const target of SESSION_TARGETS) {
    const signedIn = await visitRequest(worker, own, target, visitCookie(worker, own.principal, own.visit.token));
    const anonymous = await visitRequest(worker, own, target, null);
    if (signedIn.status !== 200 || anonymous.status < 400) {
      found.push(`${target} as ${own.label} answered ${signedIn.status} signed in and ${anonymous.status} anonymous`);
    }
    for (const [name, cookie] of [
      [otherName, crossed],
      [ownName, `${ownName}=${value}`],
    ]) {
      const answer = await visitRequest(worker, own, target, cookie ?? null);
      if (answer.status !== anonymous.status || answer.text !== anonymous.text) {
        found.push(
          `${target} as ${own.label} with the session of ${other.label} in ${name} answered ${answer.status} ${answer.text}`,
        );
      }
    }
  }
  return found;
}

function leakyStoreRoutes(): RouteModule {
  const read = defineRoute({
    method: "get",
    path: "/v1/store/leak/orders/{id}",
    operationId: LEAKY_ORDER_OPERATION,
    policy: PUBLIC,
    request: { params: IdParam },
    responses: { 200: json(z.object({ id: z.string(), amount: z.number() })), ...problemResponses },
  });
  return {
    file: "leaky-store/leaky-store.routes.ts",
    registerRoutes: (app: App) => {
      app.openapi(read, async (c) => {
        const [order] = await c.var.deps.db.execute<{ id: string; amount: number }>(
          sql`select id, amount from orders where id = ${c.req.valid("param").id}`,
        );
        if (!order) {
          throw new AppError("not_found", PLAIN_DETAIL, { detail: "order not found" });
        }
        return c.json({ id: order.id, amount: order.amount }, 200);
      });
    },
  };
}

const KMS_ANSWER_REASON =
  "only a key that a real service answers for goes below 400, no seed holds one, and a key row has no mode for a CLI limited to test to anchor on; kms.vault.test.ts and kms.pkcs11.test.ts cover the way through";

const FULL_PRODUCT_ROUTES: Readonly<Record<string, string>> = {
  "POST /v1/kms-keys/{id}/rotate-issuer": KMS_ANSWER_REASON,
  "POST /v1/kms-keys/{id}/reseller-issuer": KMS_ANSWER_REASON,
  "POST /v1/kms-keys/{id}/distribution-issuer": KMS_ANSWER_REASON,
  "POST /v1/kms-keys/{id}/root": KMS_ANSWER_REASON,
  "POST /v1/scim/groups/{id}/mappings":
    "a SCIM group row has no mode, so a CLI limited to test holds no writable group to anchor on, and the role and the products of the body are checked against the vendor of the group; each group is probed with each role and each product instead",
  "PATCH /v1/products/{id}/roots/{rootId}":
    "only a root added for a rotation answers below 400 and an anchor takes the first seeded root, which is a current one; each product is probed with each root instead",
  "POST /v1/products/{id}/roots/{rootId}/promote":
    "only a root added for a rotation answers below 400 and an anchor takes the first seeded root, which is a current one; each product is probed with each root instead",
  "POST /v1/products/{id}/roots/{rootId}/retire":
    "only a root added for a rotation answers below 400 and an anchor takes the first seeded root, which is a current one; each product is probed with each root instead",
  "POST /v1/distribution/brands":
    "needs the brand schema of its product together with a reseller of that product, and an anchor picks each from any seeded row; distribution.test.ts covers the successful path",
  "POST /v1/resellers/{id}/issuers/{kid}/certificate":
    "installs an issuer+jwt signed by the root, which no probe carries, so no anchor answers below 400; resellers.test.ts covers it",
  "POST /v1/resellers/{id}/emission-reports":
    "takes a bundle signed by the issuer of the reseller, which no probe carries, so no anchor answers below 400; each reseller is probed instead and emission-reports.test.ts covers the successful path",
  "POST /v1/resellers/{id}/emission-reports/pull":
    "reaches the server of the reseller, which no probe has, so no anchor answers below 400; each reseller is probed instead and emission-reports.test.ts covers the successful path",
  "GET /v1/reports/emission/signed":
    "only a product with the exchange and an issuer with report.sign answers below 400 and an anchor takes the first seeded product; each product is probed instead",
  "POST /v1/resellers":
    "only a plan of kind reseller answers below 400 with planId and an anchor takes the first seeded plan of the product; each product is probed with each plan instead",
  "POST /v1/resellers/{id}/plan":
    "only a plan of kind reseller of its product answers below 400 and an anchor takes the first seeded plan; each reseller is probed with each plan instead",
  "DELETE /v1/resellers/{id}/invitations/{invitationId}":
    "an invitation row has no mode, so a CLI limited to test holds no writable invitation to anchor on; each reseller is probed with each invitation instead",
  "DELETE /v1/resellers/{id}/members/{userId}":
    "a member row has no mode, so a CLI limited to test holds no writable member to anchor on; each reseller is probed with each member instead",
  "POST /v1/resellers/{id}/issuers/{kid}/revoke":
    "the first seeded reseller holds only a pending issuer, because its product has a root whose key no seed can open, so its anchors answer 409; each reseller is probed with each issuer instead",
};

const SLOT_TABLES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "POST /v1/kms-keys/{id}/rotate-issuer": { id: "kms_keys", productId: "products" },
  "POST /v1/kms-keys/{id}/reseller-issuer": { id: "kms_keys", resellerId: "resellers" },
  "POST /v1/kms-keys/{id}/distribution-issuer": { id: "kms_keys", productId: "products" },
  "POST /v1/kms-keys/{id}/root": { id: "kms_keys", productId: "products" },
  "PATCH /v1/products/{id}/roots/{rootId}": { id: "products", rootId: "roots" },
  "POST /v1/products/{id}/roots/{rootId}/promote": { id: "products", rootId: "roots" },
  "POST /v1/products/{id}/roots/{rootId}/retire": { id: "products", rootId: "roots" },
  "POST /v1/distribution/brands": { productId: "products", resellerId: "resellers" },
  "POST /v1/distribution/issuers/{kid}/revoke": { kid: "distribution_issuers" },
  "GET /v1/artifact-files/{fileId}/content": { dl: "artifact_downloads" },
  "POST /v1/product-grants": { subjectId: "api_keys" },
  "POST /v1/scim/groups/{id}/mappings": { id: "scim_groups", customRoleId: "role_definitions", productIds: "products" },
  "POST /v1/providers/{id}/events/{eventId}/retry": { eventId: "provider_events" },
  "PUT /v1/stripe/assignments/{productId}": { connectionId: "stripe_connections" },
  "PATCH /v1/providers/{id}/mappings/{mappingId}": { id: "payment_providers", mappingId: "provider_mappings" },
  "DELETE /v1/providers/{id}/mappings/{mappingId}": { id: "payment_providers", mappingId: "provider_mappings" },
  "POST /v1/resellers/{id}/issuers/{kid}/certificate": { id: "resellers", kid: "reseller_issuers" },
  "POST /v1/resellers/{id}/issuers/{kid}/revoke": { id: "resellers", kid: "reseller_issuers" },
  "DELETE /v1/resellers/{id}/members/{userId}": { id: "resellers", userId: "reseller_members" },
  "POST /v1/resellers": { productId: "products", planId: "plans" },
  "POST /v1/resellers/{id}/plan": { id: "resellers", planId: "plans" },
  "DELETE /v1/resellers/{id}/invitations/{invitationId}": { id: "resellers", invitationId: "invitations" },
};

const CLOUD_ONLY_ROUTES: Readonly<Record<string, string>> = {
  "GET /v1/cloud/vendors":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendors.test.ts covers it in cloud",
  "POST /v1/cloud/vendors":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendors.test.ts covers it in cloud",
  "GET /v1/cloud/billing":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "POST /v1/cloud/billing/checkout":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "PUT /v1/cloud/billing/subscription":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "POST /v1/cloud/billing/cancel":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "POST /v1/cloud/billing/resume":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "POST /v1/cloud/billing/sync":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "POST /v1/cloud/billing/portal":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-billing.test.ts covers it in cloud",
  "GET /v1/cloud/support-access":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-support-access.test.ts covers it in cloud",
  "POST /v1/cloud/support-access/{id}/approve":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-support-access.test.ts covers it in cloud",
  "DELETE /v1/cloud/support-access/{id}":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-support-access.test.ts covers it in cloud",
  "GET /v1/cloud/vendor/move":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-data.move.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/move":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-data.move.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/move/cancel":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-data.move.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/move/finish":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; cloud-data.move.test.ts covers it in cloud",
  "GET /v1/cloud/vendor/delete":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendor-deletion.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/delete":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendor-deletion.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/delete/cancel":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendor-deletion.test.ts covers it in cloud",
  "POST /v1/cloud/vendor/delete/customer-subscriptions/cancel":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendor-deletion.test.ts covers it in cloud",
  "GET /v1/cloud/vendor/slug":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendors.slug.test.ts covers it in cloud",
  "PUT /v1/cloud/vendor/slug":
    "answers 404 outside the cloud profile and the isolation bases are self-hosted; vendors.slug.test.ts covers it in cloud",
};

const RAW_BODIES: Readonly<Record<string, Uint8Array>> = {
  "PUT /v1/artifacts/{id}/files/{fileId}/content": UPLOAD_PROBE,
};

const READS_PRODUCT_ROW = new Set([
  "POST /v1/relays",
  "POST /v1/trials",
  "POST /v1/licenses/bulk/preview",
  "PUT /v1/stripe/assignments/{productId}",
  "POST /v1/artifacts",
  "POST /v1/prices",
  "POST /v1/store-plans",
  "POST /v1/store-plans/quote",
  "PATCH /v1/store-settings/{productId}",
  "POST /v1/providers/{id}/mappings",
  "POST /v1/product-grants",
]);

const rowKeyOf = ({ table, row }: Stored) =>
  table === "product_modes" || table === "store_settings"
    ? `${table}:${row.vendor_id}:${row.product_id}:${row.mode}`
    : `${table}:${row.id}`;

function createdProducts(route: Route, after: readonly Stored[], before: ReadonlySet<string>): ReadonlySet<unknown> {
  if (!CREATES_PRODUCT.has(route.where)) {
    return new Set();
  }
  return new Set(
    after.filter((stored) => stored.table === "products" && !before.has(rowKeyOf(stored))).map(({ row }) => row.id),
  );
}

function isNewProductRow(stored: Stored, created: ReadonlySet<unknown>, before: ReadonlySet<string>): boolean {
  if (before.has(rowKeyOf(stored))) {
    return false;
  }
  if (stored.table === "products") {
    return created.has(stored.row.id);
  }
  if (stored.table === "product_modes" || stored.table === "store_settings") {
    return created.has(stored.row.product_id);
  }
  if (stored.table === "support_levels") {
    return created.has(stored.row.product_id);
  }
  return stored.table === "plans" && stored.row.is_system === true && created.has(stored.row.product_id);
}

const POLICY_SCOPES = new Map(ALL_POLICIES.map((policy) => [policy.name, policy.scope]));

const UNSEEDED_TENANT_TABLES: Readonly<Record<string, string>> = {
  usage_rollup_cursors:
    "no route reads or writes it; only the usage rollup job does, with marquekey_worker (usage.rollup.test.ts)",
  widget_bundles: "example table of the harness tests, filled by each test",
  widget_notes: "example table of the harness tests, filled by each test",
};

const random = seededRandom("isolation:principals");
const vendorA = fixtureId(random, "ven_");
const vendorB = fixtureId(random, "ven_");
const resellerR = fixtureId(random, "rsl_");
const vendorO = fixtureId(random, "ven_");
const vendorI = fixtureId(random, "ven_");
const keyProduct = fixtureId(random, "prod_");

const OWNER: Actor = { label: "vendor A", principal: { vendorId: vendorA, mode: "test", resellerId: null } };
const LIVE: Actor = { label: "live mode", principal: { vendorId: vendorA, mode: "live", resellerId: null } };
const ENVIRONMENT_MODE = "e_staging";
const ENVIRONMENT: Actor = {
  label: "environment",
  principal: { vendorId: vendorA, mode: ENVIRONMENT_MODE, resellerId: null },
};
const RESELLER: Actor = { label: "reseller R", principal: { vendorId: vendorA, mode: "test", resellerId: resellerR } };
const SEEDED: Actor[] = [
  OWNER,
  { label: "vendor B", principal: { vendorId: vendorB, mode: "test", resellerId: null } },
  LIVE,
  ENVIRONMENT,
  RESELLER,
];
const CLI_TEST: Actor = {
  label: "CLI test only",
  principal: { vendorId: vendorA, mode: "test", resellerId: null, credential: "cli", modeMax: "test" },
  writesOnlyTestData: true,
};
const OTHER_PRODUCT_KEY: Actor = {
  label: "API key of another product",
  principal: {
    vendorId: vendorA,
    mode: "test",
    resellerId: null,
    credential: "api_key",
    productIds: [keyProduct],
  },
};
const ACTORS: Actor[] = [...SEEDED, CLI_TEST, OTHER_PRODUCT_KEY];
const TEST_CREDENTIALS: Actor[] = [
  { label: "test API key", principal: { vendorId: vendorA, mode: "test", resellerId: null, credential: "api_key" } },
  CLI_TEST,
  { label: "developer in test", principal: { vendorId: vendorA, mode: "test", resellerId: null, role: "developer" } },
  { label: "developer in live", principal: { vendorId: vendorA, mode: "live", resellerId: null, role: "developer" } },
];
const OPERATOR: Actor = {
  label: "operator",
  principal: { vendorId: vendorO, mode: "test", resellerId: null, isOperator: true },
};

const INSTANCE: Actor = {
  label: "instance",
  principal: { vendorId: vendorI, mode: "test", resellerId: null, credential: "instance" },
};

const RELEASE_INSTANCE: Actor = {
  label: "instance with releases",
  principal: { vendorId: vendorI, mode: "test", resellerId: null, credential: "instance", isActiveInstance: true },
};

const FLOATING_INSTANCE: Actor = {
  label: "instance with a lease",
  principal: {
    vendorId: vendorI,
    mode: "test",
    resellerId: null,
    credential: "instance",
    isActiveInstance: true,
    isFloatingInstance: true,
  },
};

const VISIT_VERIFIED_AT = new Date("2025-12-01T00:00:00Z");
const VISIT_EXPIRES_AT = new Date("2027-01-01T00:00:00Z");

const visitHost = (vendorId: string, site: "shared" | "other") =>
  `${site}-${vendorId.toLowerCase().replace("_", "-")}.store.example.test`;

const visitToken = (vendorId: string, mode: Mode) => `visit${vendorId}${mode}`;

async function openVisitSite(
  base: FixtureContext,
  site: "shared" | "other",
  customer: CustomerRow,
  connectionId: string | null,
) {
  const host = visitHost(base.tenant.vendorId, site);
  const [existing] = await base.sql<{ productId: string }[]>`
    select product_id as "productId" from product_hosts where host = ${host}`;
  const ctx = existing ? { ...base, tenant: { ...base.tenant, productId: existing.productId } } : base;
  if (!existing) {
    await makeProductHost(ctx, { host, mode: null, verifiedAt: VISIT_VERIFIED_AT });
  }
  await makeStoreSettings(ctx, {
    storeEnabled: true,
    checkoutEnabled: true,
    trialsEnabled: true,
    portalEnabled: true,
    portalDownloadsEnabled: true,
    contactSalesEnabled: true,
    paymentLinksEnabled: true,
  });
  await ctx.sql`
    update product_modes set stripe_connection_id = ${connectionId}
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = ${ctx.tenant.mode}`;
  const plan = await makePlan(ctx);
  await makePrice(ctx, { plan });
  await makeStorePlan(ctx, { plan, isPublished: true, defaultInterval: "P1M" });
  await makePlanStoreTerms(ctx, { plan });
  const license = await makeLicense(ctx, { plan, customer });
  await makeActivation(ctx, { license, status: "deactivated", deactivatedAt: VISIT_VERIFIED_AT });
  await seedReleases(ctx);
  return { ctx, license };
}

const visitSeed: IsolationSeed = {
  file: "infra/isolation.test.ts",
  seed: async (base) => {
    if (base.tenant.resellerId !== null) {
      return;
    }
    const ctx = await seedSharedProduct(base);
    const { vendorId, mode } = ctx.tenant;
    const customer = await makeCustomer(ctx);
    const contact = await makeContact(ctx, { customer, portalRole: "manager" });
    const storeCustomer = await makeStoreCustomer(ctx, { email: contact.email, emailVerifiedAt: VISIT_VERIFIED_AT });
    await makeStoreSession(ctx, {
      storeCustomer,
      tokenHash: hashSecret(visitToken(vendorId, mode)),
      expiresAt: VISIT_EXPIRES_AT,
    });
    const [connection] = await drizzle(ctx.sql)
      .select()
      .from(stripeConnections)
      .where(and(eq(stripeConnections.vendorId, vendorId), eq(stripeConnections.mode, mode)))
      .orderBy(stripeConnections.id)
      .limit(1);
    const sites = [ctx, ...(mode === "test" ? [await seedProduct(base)] : [])];
    for (const [index, site] of sites.entries()) {
      const opened = await openVisitSite(site, index === 0 ? "shared" : "other", customer, connection?.id ?? null);
      if (index === 0) {
        const plan = await makePlan(opened.ctx, { termDefault: "trial" });
        const license = await makeLicense(opened.ctx, {
          plan,
          customer,
          term: "trial",
          contractEndsAt: VISIT_EXPIRES_AT,
        });
        await makeTrial(opened.ctx, { license, customer, storeCustomer, endsAt: VISIT_EXPIRES_AT });
      }
      const usageMeter = await makeUsageMeter(opened.ctx);
      await makeUsagePeriod(opened.ctx, { license: opened.license, meter: usageMeter });
      if (connection) {
        const { license } = opened;
        if (index === 0) {
          const reseller = await makeReseller(opened.ctx, { topology: "server" });
          await makeOrder(opened.ctx, {
            customer,
            connection,
            storeCustomerId: storeCustomer.id,
            licenseId: null,
            kind: "reseller",
            soldResellerId: reseller.id,
          });
        }
        await makeOrder(opened.ctx, { customer, connection, storeCustomerId: storeCustomer.id, licenseId: license.id });
      }
      const [provider] = await ctx.sql<{ id: string }[]>`
        select id from payment_providers where vendor_id = ${vendorId} and mode = ${mode} order by id limit 1`;
      if (provider) {
        const plan = await makePlan(opened.ctx);
        await makeProviderMapping(opened.ctx, {
          provider: provider as PaymentProviderRow,
          plan,
          checkoutUrl: "https://checkout.isolation.test/buy",
        });
      }
    }
  },
};

const keyProductSeed: IsolationSeed = {
  file: "infra/isolation.test.ts:key-product",
  seed: async (base) => {
    const { vendorId, mode, resellerId } = base.tenant;
    if (vendorId !== vendorA || mode !== "test" || resellerId !== null) {
      return;
    }
    const ctx = { ...base, tenant: { ...base.tenant, productId: keyProduct } };
    await makeProduct(ctx);
    const plan = await makePlan(ctx);
    await makeStorePlan(ctx, { plan, isPublished: true, defaultInterval: "P1M" });
    const customer = await makeCustomer(ctx);
    const keyLicense = await makeLicense(ctx, { plan, customer });
    const meter = await makeUsageMeter(ctx, { key: "seats" });
    await makeUsagePeriod(ctx, { license: keyLicense, meter });
    const trialPlan = await makePlan(ctx, { termDefault: "trial" });
    const trialEnds = new Date("2026-01-15T00:00:00.000Z");
    const trialLicense = await makeLicense(ctx, {
      plan: trialPlan,
      customer,
      term: "trial",
      contractEndsAt: trialEnds,
    });
    const storeCustomer = await makeStoreCustomer(ctx);
    await makeTrial(ctx, { license: trialLicense, customer, storeCustomer, endsAt: trialEnds });
    const [provider] = await ctx.sql<{ id: string }[]>`
      select id from payment_providers where vendor_id = ${vendorId} and mode = ${mode} order by id limit 1`;
    if (provider) {
      await makeProviderMapping(ctx, { provider: provider as PaymentProviderRow, plan });
    }
    const reseller = await makeReseller(ctx);
    await makeResellerIssuer(ctx, { reseller: reseller as ResellerRow });
    await ensureResellerMember(ctx.sql, { vendorId, resellerId: reseller.id as string, role: "reseller_viewer" });
    await seedReleases(ctx);
  },
};

const releaseInstanceSeed: IsolationSeed = {
  file: "infra/isolation.test.ts:release-instance",
  seed: async (base) => seedReleases(await seedSharedProduct(base)),
};

const floatingInstanceSeed: IsolationSeed = {
  file: "infra/isolation.test.ts:floating-instance",
  seed: async (base) => {
    await withSigner(await seedSharedProduct(base));
  },
};

const VISITORS: readonly { label: string; principal: TestPrincipal; site: "shared" | "other" }[] = [
  { label: "store of vendor A", principal: OWNER.principal, site: "shared" },
  { label: "store of vendor B", principal: { vendorId: vendorB, mode: "test", resellerId: null }, site: "shared" },
  { label: "store of vendor A in live", principal: LIVE.principal, site: "shared" },
  { label: "store of another product of vendor A", principal: OWNER.principal, site: "other" },
];

function visitsOf(rows: readonly Stored[]): Actor[] {
  return VISITORS.flatMap(({ label, principal, site }) => {
    const host = visitHost(principal.vendorId, site);
    const found = rows.find((stored) => stored.table === "product_hosts" && stored.row.host === host);
    const productId = found?.row.product_id;
    return typeof productId === "string"
      ? [{ label, principal, visit: { host, productId, token: visitToken(principal.vendorId, principal.mode) } }]
      : [];
  });
}

const RESTORE_SCHEMA = `
create schema isolation;
create schema isolation_snapshot;
create unlogged table isolation.dirty (name text not null);
create view isolation.tables as
  select c.relname::text as name,
    string_agg(quote_ident(a.attname), ', ' order by a.attnum) filter (where a.attgenerated = '') as columns,
    bool_or(a.attname = 'vendor_id') as has_tenant
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
  group by c.relname;
create function isolation.touch() returns trigger language plpgsql as $$
begin
  insert into isolation.dirty (name) values (tg_argv[0]);
  return null;
end $$;
do $$
declare target record;
begin
  for target in
    select c.oid::regclass as relation, root.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_class root on root.oid = coalesce(pg_partition_root(c.oid), c.oid)
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format(
      'create trigger isolation_touch after insert or update or delete or truncate on %s for each statement execute function isolation.touch(%L)',
      target.relation, target.name);
  end loop;
  for target in select name from isolation.tables loop
    execute format('create table isolation_snapshot.%I (like public.%I)', target.name, target.name);
  end loop;
end $$;
create function isolation.refill(target text, columns text, source text, contents jsonb) returns void
language plpgsql as $$
begin
  perform set_config('${REPLICATION_ROLE_SETTING}', 'replica', true);
  perform set_config('${RETENTION_SETTING}', 'on', true);
  execute format('delete from public.%I', target);
  execute format('insert into public.%I (%s) overriding system value select %s from %s', target, columns, columns, source)
  using contents;
end $$;
create function isolation.load(contents jsonb) returns void language plpgsql as $$
declare target record;
begin
  for target in select name, columns from isolation.tables loop
    perform isolation.refill(target.name, target.columns,
      format('jsonb_populate_recordset(null::public.%I, $1)', target.name), coalesce(contents -> target.name, '[]'));
  end loop;
  truncate isolation.dirty;
end $$;
create function isolation.dump() returns jsonb language plpgsql as $$
declare
  target text;
  contents jsonb := '{}';
  stored jsonb;
begin
  for target in select name from isolation.tables loop
    execute format('select jsonb_agg(t) from public.%I t', target) into stored;
    if stored is not null then
      contents := contents || jsonb_build_object(target, stored);
    end if;
  end loop;
  return contents;
end $$;
create function isolation.snapshot() returns void language plpgsql as $$
declare target text;
begin
  for target in select name from isolation.tables loop
    execute format('delete from isolation_snapshot.%I', target);
    execute format('insert into isolation_snapshot.%I select * from public.%I', target, target);
  end loop;
  truncate isolation.dirty;
end $$;
create function isolation.open_environment() returns trigger language plpgsql as $$
begin
  insert into public.product_modes (vendor_id, product_id, mode)
    values (new.vendor_id, new.id, '${ENVIRONMENT_MODE}') on conflict do nothing;
  insert into public.store_settings (vendor_id, product_id, mode)
    values (new.vendor_id, new.id, '${ENVIRONMENT_MODE}') on conflict do nothing;
  insert into public.environments (vendor_id, product_id, slug, mode, name, color)
    values (new.vendor_id, new.id, 'staging', '${ENVIRONMENT_MODE}', 'Staging', '#7c3aed') on conflict do nothing;
  return null;
end $$;
create unlogged table isolation.seed_order (id text primary key, position bigserial);
create function isolation.remember() returns trigger language plpgsql as $$
declare key text := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'kid');
begin
  if key is not null then
    insert into isolation.seed_order (id) values (key) on conflict do nothing;
  end if;
  return null;
end $$;
create function isolation.record(enabled boolean) returns void language plpgsql as $$
declare target record;
begin
  if enabled then
    truncate isolation.seed_order;
  end if;
  for target in
    select c.oid::regclass as relation
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
  loop
    execute format('drop trigger if exists isolation_remember on %s', target.relation);
    if enabled then
      execute format(
        'create trigger isolation_remember after insert on %s for each row execute function isolation.remember()',
        target.relation);
    end if;
  end loop;
end $$;
create view isolation.links as
  select child.relname::text as child, parent.relname::text as parent,
    (select json_agg(a.attname order by k.position) from unnest(c.conkey) with ordinality k(num, position)
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num)::text as columns,
    (select json_agg(a.attname order by k.position) from unnest(c.confkey) with ordinality k(num, position)
      join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num)::text as refs
  from pg_constraint c
  join pg_class child on child.oid = c.conrelid
  join pg_class parent on parent.oid = c.confrelid
  join pg_namespace n on n.oid = child.relnamespace
  where c.contype = 'f' and c.conparentid = 0 and n.nspname = 'public' and not child.relispartition;
create function isolation.restore() returns void language plpgsql as $$
declare target record;
begin
  for target in
    select t.name, t.columns from isolation.tables t where t.name in (select d.name from isolation.dirty d)
  loop
    perform isolation.refill(target.name, target.columns, format('isolation_snapshot.%I', target.name), null);
  end loop;
  truncate isolation.dirty;
end $$;
`;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const literal = (name: string) => `'${name.replaceAll("'", "''")}'`;

function resolve(doc: Document, node: SchemaNode | undefined): SchemaNode | undefined {
  return node?.$ref ? doc.components?.schemas?.[node.$ref.split("/").pop() ?? ""] : node;
}

function isWebAuthnCredential(schema: SchemaNode | undefined): boolean {
  return WEBAUTHN_CREDENTIAL.every((name) => name in (schema?.properties ?? {}));
}

function isIdSchema(schema: SchemaNode | undefined): boolean {
  return schema?.[ID_EXTENSION] === true || schema?.items?.[ID_EXTENSION] === true;
}

function bodySlots(doc: Document, node: SchemaNode | undefined, at: string[] = [], isParentOptional = false): Slot[] {
  const schema = resolve(doc, node);
  if (isWebAuthnCredential(schema)) {
    return [];
  }
  return Object.entries(schema?.properties ?? {}).flatMap(([name, child]): Slot[] => {
    const resolved = resolve(doc, child);
    const isOptional = isParentOptional || !(schema?.required ?? []).includes(name);
    if (isIdSchema(resolved)) {
      return [{ kind: "body", name, at: [...at, name], isArray: resolved?.type === "array", isOptional }];
    }
    return resolved?.properties ? bodySlots(doc, resolved, [...at, name], isOptional) : [];
  });
}

function requiredChoices(parameter: Parameter): string[] {
  const example = parameter.example ?? parameter.schema?.example;
  return parameter.schema?.enum ?? (typeof example === "string" ? [example] : []);
}

function pathChoices(parameter: Parameter | undefined): string[] | undefined {
  const schema = parameter?.schema;
  const closed = schema?.anyOf?.flatMap((branch) => branch.enum ?? []) ?? [];
  const example = parameter?.example ?? schema?.example;
  return closed.length > 0 && typeof example === "string" ? [...closed, example] : schema?.enum;
}

function vendorRoutes(client: RouteClient, fullProduct: Readonly<Record<string, string>>): Route[] {
  const doc = client.app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "isolation", version: "0" },
  }) as Document;
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      const scope = POLICY_SCOPES.get(operation?.["x-auth-policy"] ?? "");
      if (!operation || !scope) {
        return [];
      }
      const schema = operation.requestBody?.content?.["application/json"]?.schema;
      const slots: Slot[] = [
        ...[...path.matchAll(/\{(\w+)\}/g)].map(([, name = ""]): Slot => {
          const parameter = operation.parameters?.find(
            (candidate) => candidate.in === "path" && candidate.name === name,
          );
          const example = parameter?.example ?? parameter?.schema?.example;
          if (name === SLUG && isVisitPath(path)) {
            return { kind: "path", name, isSlug: true, at: [], isArray: false, isOptional: false, example };
          }
          const choices = pathChoices(parameter);
          if (!choices && !isIdSchema(parameter?.schema) && typeof example !== "string") {
            throw new Error(
              `${method.toUpperCase()} ${path}: the path parameter ${name} is neither an id, an enum nor a string with an example`,
            );
          }
          return {
            kind: "path",
            name,
            choices: choices ?? (isIdSchema(parameter?.schema) ? undefined : [example as string]),
            at: [],
            isArray: false,
            isOptional: false,
            example: parameter?.example ?? parameter?.schema?.example,
          };
        }),
        ...(operation.parameters ?? [])
          .filter((parameter) => parameter.in === "query" && (isIdSchema(parameter.schema) || parameter.required))
          .map(
            (parameter): Slot => ({
              kind: "query",
              name: parameter.name,
              ...(isIdSchema(parameter.schema) ? {} : { choices: requiredChoices(parameter) }),
              at: [],
              isArray: false,
              isOptional: !parameter.required,
              example: parameter.example ?? parameter.schema?.example,
            }),
          ),
        ...bodySlots(doc, schema),
      ];
      const body = schema ? structuredClone(resolve(doc, schema)?.example ?? {}) : undefined;
      const where = `${method.toUpperCase()} ${path}`;
      const isFullProduct = Object.hasOwn(fullProduct, where);
      const requiresIdempotencyKey = (operation.parameters ?? []).some(
        ({ in: place, name, required }) => place === "header" && name === IDEMPOTENCY_HEADER && required,
      );
      return [{ where, method, path, scope, slots, body, isFullProduct, requiresIdempotencyKey }];
    }),
  );
}

const SLUG = "slug";

const VISIT_PATH = /^\/v1\/(store|portal|public)\//;

const isVisitPath = (path: string) => VISIT_PATH.test(path);

const isVisitRoute = (route: Route) => route.scope === "public" && isVisitPath(route.path);

function visitCookie(worker: Worker, principal: TestPrincipal, token: string): string {
  const mode = liveOrTestSchema.parse(principal.mode);
  return `${sessionCookieName(mode)}=${storeSessionCookie(worker.harness.deps, { vendorId: principal.vendorId, mode }, token)}`;
}

function visitHeaders(principal: TestPrincipal, visit: Visit, cookie: string | null): Record<string, string> {
  return {
    ...(cookie === null ? {} : { cookie }),
    origin: `http://${visit.host}`,
    ...(principal.mode === "test" ? { [STORE_MODE_HEADER]: principal.mode } : {}),
  };
}

function visitRequest(worker: Worker, actor: Visitor, target: string, cookie: string | null) {
  return worker.client.request(null, "get", `http://${actor.visit.host}${target}`, undefined, {
    headers: visitHeaders(actor.principal, actor.visit, cookie),
  });
}

const ghostSlugOf = (slug: string) => `${slug.slice(0, -1)}${slug.endsWith("0") ? "1" : "0"}`;

function slugsOf(rows: readonly Stored[]): Map<string, string> {
  return new Map(
    rows.flatMap(({ table, row }) =>
      table === "products" && typeof row.id === "string" && typeof row.slug === "string"
        ? [
            [row.id, row.slug],
            [ghostOf(row.id), ghostSlugOf(row.slug)],
          ]
        : [],
    ),
  );
}

function replaceSlug({ slugs }: Pick<Worker, "slugs">, text: string, id: string): string {
  const slug = slugs.get(id);
  const ghost = slugs.get(ghostOf(id));
  return slug && ghost ? text.replaceAll(slug, ghost) : text;
}

const isIdSlot = (slot: Slot) => slot.choices === undefined;

const isPerSlot = (route: Route) => !route.isFullProduct && route.slots.filter(isIdSlot).length > 1;

const isIsolatedWrite = (route: Route) => (isPerSlot(route) || isVisitRoute(route)) && route.method !== "get";

const keyOf = (fill: readonly Value[]) => JSON.stringify(fill.map((value) => (value === UNSET ? null : value)));

function product(options: readonly (readonly Value[])[]): Value[][] {
  return options.reduce<Value[][]>(
    (combos, values) => combos.flatMap((combo) => values.map((value): Value[] => [...combo, value])),
    [[]],
  );
}

interface Trimmed {
  all: Value[][];
  table?: string;
}

function alongChoices(route: Route, every: readonly (readonly Value[])[], catalog: Catalog): Trimmed {
  const isChoice = route.slots.map((slot) => !isIdSlot(slot));
  const idSlots = route.slots.filter(isIdSlot);
  const [idSlot] = idSlots;
  const resolved = idSlot && !route.isFullProduct && idSlots.length === 1 ? tableOf(route, idSlot, catalog) : undefined;
  if (!resolved || !("table" in resolved) || idSlots.length === route.slots.length) {
    return { all: product(every) };
  }
  const tableOfId = new Map(catalog.rows.map((stored) => [rowIdOf(stored.row), stored.table]));
  const groupOf = (value: Value) => {
    const tables = new Set(idsIn(value).map((id) => tableOfId.get(id) ?? ""));
    return tables.size === 0 || (tables.size === 1 && tables.has(resolved.table))
      ? resolved.table
      : [...tables].join(",");
  };
  const choices = product(every.filter((_, index) => isChoice[index]));
  const values = every[isChoice.indexOf(false)] ?? [];
  const fillOf = (choice: readonly Value[] | undefined, value: Value) => {
    const left = [...(choice ?? [])];
    return isChoice.map((isChoiceSlot) => (isChoiceSlot ? (left.shift() ?? UNSET) : value));
  };
  if (choices.length === 0) {
    return { all: [], table: resolved.table };
  }
  const groups = new Map<string, Value[]>();
  for (const value of values) {
    const group = groupOf(value);
    const members = groups.get(group);
    if (members) {
      members.push(value);
    } else {
      groups.set(group, [value]);
    }
  }
  const all = [...groups.entries()].flatMap(([group, members]) =>
    group === resolved.table
      ? members.flatMap((value) => choices.map((choice) => fillOf(choice, value)))
      : Array.from({ length: Math.max(members.length, choices.length) }, (_, row) =>
          fillOf(choices[row % choices.length], members[row % members.length] ?? UNSET),
        ),
  );
  return { all, table: resolved.table };
}

function plural(name: string): string {
  if (name.endsWith("s")) {
    return name;
  }
  return name.endsWith("y") ? `${name.slice(0, -1)}ies` : `${name}s`;
}

const singular = (name: string) => (name.endsWith("ies") ? `${name.slice(0, -3)}y` : name.replace(/s$/, ""));

const snakeOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();

const PREFIX = /^[a-z]+_/;

const prefixOf = (id: unknown) => (typeof id === "string" ? PREFIX.exec(id)?.[0] : undefined);

function entityOf(route: Route, slot: Slot): string {
  if (slot.kind === "path" && (slot.name === "id" || slot.name === "kid")) {
    const segments = route.path.split("/");
    return segments[segments.indexOf(`{${slot.name}}`) - 1] ?? "";
  }
  return plural(slot.name.replace(/_?[Ii]ds?$/, ""));
}

function exampleOf(route: Route, slot: Slot): unknown {
  if (slot.kind !== "body") {
    return slot.example;
  }
  const value = slot.at.reduce<unknown>(
    (node, key) => (node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined),
    route.body,
  );
  return Array.isArray(value) ? value[0] : value;
}

interface Catalog {
  rows: readonly Stored[];
  links: readonly Link[];
  order: ReadonlyMap<string, number>;
}

function tablePrefix(catalog: Catalog, table: string): string | undefined {
  const prefixes = new Set(
    catalog.rows.filter((stored) => stored.table === table).map(({ row }) => prefixOf(rowIdOf(row))),
  );
  const [only] = prefixes;
  return prefixes.size === 1 ? only : undefined;
}

type Resolved = { table: string } | { problem: string };

function tableOf(route: Route, slot: Slot, catalog: Catalog): Resolved {
  if (slot.isSlug) {
    return { table: "products" };
  }
  const declared = SLOT_TABLES[route.where]?.[slot.name];
  if (declared !== undefined) {
    return { table: declared };
  }
  const names = [...new Set(catalog.rows.filter(({ row }) => rowIdOf(row) !== null).map(({ table }) => table))];
  const hint = prefixOf(exampleOf(route, slot));
  const parentsOnly = (matches: readonly string[]) =>
    matches.filter(
      (name) =>
        !catalog.links.some((link) => link.child === name && link.parent !== name && matches.includes(link.parent)),
    );
  const entity = snakeOf(entityOf(route, slot));
  const steps = [
    hint ? names.filter((name) => tablePrefix(catalog, name) === hint) : [],
    names.filter((name) => name === entity),
    names.filter((name) => name.endsWith(`_${entity}`)),
    names.filter((name) => name.startsWith(`${singular(entity)}_`)),
  ];
  const table = steps.map(parentsOnly).find((matches) => matches.length === 1)?.[0];
  const about = `${route.where}: the id slot ${slot.name}`;
  if (!table) {
    return {
      problem: `${about} matches no seeded table; name it after its table or add the route to FULL_PRODUCT_ROUTES`,
    };
  }
  const prefix = tablePrefix(catalog, table);
  if (!prefix || (hint && hint !== prefix)) {
    return {
      problem: `${about} resolves to ${table}, whose ids start with ${prefix ?? "mixed prefixes"}, not ${hint}`,
    };
  }
  return { table };
}

function fitOf(principal: TestPrincipal, { table, row }: Stored, home: unknown): number {
  const matches = (column: string, value: unknown) => !(column in row) || row[column] === value;
  const isHome = home === undefined || (table === "products" ? row.id === home : matches("product_id", home));
  return (
    Number(matches("mode", principal.mode)) + Number(matches("reseller_id", principal.resellerId)) + Number(isHome)
  );
}

const valuesAt = (row: Row, columns: readonly string[]) => columns.map((column) => row[column]);

const sameValues = (left: readonly unknown[], right: readonly unknown[]) =>
  left.every((value) => value !== null && value !== undefined) &&
  right.every((value) => value !== null && value !== undefined)
    ? JSON.stringify(left) === JSON.stringify(right)
    : true;

function isConsistent(catalog: Catalog, chosen: readonly Stored[]): boolean {
  return chosen.every((left, i) =>
    chosen.every((right, j) => {
      if (i === j) {
        return true;
      }
      const direct = catalog.links.filter((link) => link.child === left.table && link.parent === right.table);
      const shared = catalog.links.flatMap((mine) =>
        mine.child === left.table
          ? catalog.links
              .filter(
                (theirs) =>
                  theirs.child === right.table &&
                  theirs.parent === mine.parent &&
                  theirs.parent !== left.table &&
                  theirs.parent !== right.table &&
                  theirs.columns.join() === mine.columns.join() &&
                  theirs.refs.join() === mine.refs.join(),
              )
              .map((theirs) => [mine, theirs] as const)
          : [],
      );
      return (
        direct.every((link) => sameValues(valuesAt(left.row, link.columns), valuesAt(right.row, link.refs))) &&
        shared.every(([mine, theirs]) =>
          sameValues(valuesAt(left.row, mine.columns), valuesAt(right.row, theirs.columns)),
        )
      );
    }),
  );
}

const SEARCH_LIMIT = 100_000;

function consistentSet(catalog: Catalog, candidates: readonly (readonly Stored[])[]): Stored[] | undefined {
  let visited = 0;
  const search = (chosen: Stored[]): Stored[] | undefined => {
    if (chosen.length === candidates.length) {
      return chosen;
    }
    for (const next of candidates[chosen.length] ?? []) {
      visited += 1;
      const tried = [...chosen, next];
      const found = visited <= SEARCH_LIMIT && isConsistent(catalog, tried) ? search(tried) : undefined;
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return search([]);
}

type Anchors = { ids: (string | undefined)[] } | { problem: string };

function anchorsOf(route: Route, catalog: Catalog, own: readonly Stored[], actor: Actor): Anchors {
  const slots = route.slots.flatMap((slot, index) => (isIdSlot(slot) ? [{ slot, index }] : []));
  const resellerId = actor.principal.resellerId;
  const home =
    resellerId === null
      ? undefined
      : own.find(({ table, row }) => table === "resellers" && row.id === resellerId)?.row.product_id;
  const tables: string[] = [];
  const candidates: Stored[][] = [];
  for (const { slot } of slots) {
    const resolved = tableOf(route, slot, catalog);
    if ("problem" in resolved) {
      return resolved;
    }
    const rank = (stored: Stored) => catalog.order.get(rowIdOf(stored.row) ?? "") ?? Number.MAX_SAFE_INTEGER;
    const mine = own
      .filter((stored) => stored.table === resolved.table && rowIdOf(stored.row) !== null)
      .sort(
        (left, right) =>
          fitOf(actor.principal, right, home) - fitOf(actor.principal, left, home) ||
          rank(left) - rank(right) ||
          String(rowIdOf(left.row)).localeCompare(String(rowIdOf(right.row))),
      );
    if (mine.length === 0) {
      return { problem: `${route.where}: no anchor for ${actor.label} in ${resolved.table} (slot ${slot.name})` };
    }
    tables.push(resolved.table);
    candidates.push(mine);
  }
  const chosen = consistentSet(catalog, candidates);
  if (!chosen) {
    return {
      problem: `${route.where}: no consistent anchors for ${actor.label} in ${tables.join(", ")} through their foreign keys`,
    };
  }
  const wrong = chosen.find((stored) => prefixOf(rowIdOf(stored.row)) !== tablePrefix(catalog, stored.table));
  if (wrong) {
    return {
      problem: `${route.where}: the anchor ${rowIdOf(wrong.row)} does not have the id prefix of ${wrong.table}`,
    };
  }
  const ids = route.slots.map((): string | undefined => undefined);
  slots.forEach(({ index }, position) => {
    ids[index] = rowIdOf(chosen[position]?.row ?? {}) ?? undefined;
  });
  return { ids };
}

interface Fills {
  all: Value[][];
  anchored: Value[][];
  problem?: string;
  trimmedTable?: string;
}

function idsOfTable(catalog: Catalog, own: readonly Stored[], ids: readonly string[], table: string): string[] {
  const ofTable = new Set(
    catalog.rows.flatMap((stored) => (stored.table === table ? [rowIdOf(stored.row) ?? ""] : [])),
  );
  const ownIds = new Set(own.map(({ row }) => rowIdOf(row)));
  const visibleStranger = own.find((stored) => stored.table !== table);
  const strangers = new Set(
    [
      ids.find((id) => !ofTable.has(id)),
      ids.find((id) => !ofTable.has(id) && !ownIds.has(id)),
      visibleStranger === undefined ? undefined : rowIdOf(visibleStranger.row),
    ].filter((id): id is string => id !== undefined && id !== null && !ofTable.has(id)),
  );
  return ids.filter((id) => ofTable.has(id) || strangers.has(id));
}

function slotTableOf(route: Route, slot: Slot, catalog: Catalog): string | undefined {
  if (!isPerSlot(route)) {
    return undefined;
  }
  const resolved = tableOf(route, slot, catalog);
  return "table" in resolved ? resolved.table : undefined;
}

function fills(route: Route, ids: readonly string[], catalog: Catalog, own: readonly Stored[], actor: Actor): Fills {
  const products = new Set(catalog.rows.flatMap(({ table, row }) => (table === "products" ? [row.id] : [])));
  const found = anchorsOf(route, catalog, own, actor);
  const anchors = "ids" in found ? found.ids : [];
  const every = route.slots.map((slot, index): Value[] => {
    if (slot.choices) {
      return slot.choices;
    }
    const anchor = anchors[index];
    const slotTable = route.isFullProduct ? SLOT_TABLES[route.where]?.[slot.name] : slotTableOf(route, slot, catalog);
    const slotIds = slotTable === undefined ? ids : idsOfTable(catalog, own, ids, slotTable);
    const single = (slot.isSlug ? slotIds.filter((id) => products.has(id)) : slotIds).map(
      (id): Value => (slot.isArray ? [id] : id),
    );
    const others = anchor && slot.isArray ? slotIds.filter((id) => id !== anchor) : [];
    const mixed = others.flatMap((id): Value[] => [
      [anchor ?? "", id],
      [id, anchor ?? ""],
    ]);
    const unset: Value[] = slot.isOptional ? [UNSET] : [];
    return [...unset, ...single, ...mixed];
  });
  if (!isPerSlot(route)) {
    const { all, table } = alongChoices(route, every, catalog);
    return { all, anchored: [], ...(table === undefined ? {} : { trimmedTable: table }) };
  }
  if ("problem" in found) {
    return { all: [], anchored: [], problem: found.problem };
  }
  const held = route.slots.map((slot, index): Value[] => {
    const anchor = anchors[index];
    if (slot.choices || anchor === undefined) {
      return slot.choices ?? [];
    }
    const value = slot.isArray ? [anchor] : anchor;
    return slot.isOptional ? [value, UNSET] : [value];
  });
  const anchored = product(held.map((values, index) => (route.slots[index]?.isOptional ? values.slice(0, 1) : values)));
  const unique = new Map<string, Value[]>();
  for (const fill of [
    ...anchored,
    ...route.slots.flatMap((slot, attacked) =>
      isIdSlot(slot) ? product(held.map((values, index) => (index === attacked ? (every[index] ?? []) : values))) : [],
    ),
  ]) {
    unique.set(keyOf(fill), fill);
  }
  return { all: [...unique.values()], anchored };
}

function setAt(target: unknown, at: readonly string[], value: unknown) {
  let node = target as Record<string, unknown>;
  for (const key of at.slice(0, -1)) {
    node[key] ??= {};
    node = node[key] as Record<string, unknown>;
  }
  node[at.at(-1) ?? ""] = value;
}

function requestFor({ slugs }: Pick<Worker, "slugs">, route: Route, fill: readonly Value[]) {
  let target = route.path;
  const query = new URLSearchParams();
  const body = route.body === undefined ? undefined : structuredClone(route.body);
  route.slots.forEach((slot, index) => {
    const value = fill[index];
    if (value === UNSET || value === undefined) {
      return;
    }
    if (slot.kind === "path" && typeof value === "string") {
      target = target.replace(`{${slot.name}}`, slot.isSlug ? (slugs.get(value) ?? value) : value);
    } else if (slot.kind === "query" && typeof value === "string") {
      query.set(slot.name, value);
    } else {
      setAt(body, slot.at, value);
    }
  });
  return {
    target: query.size > 0 ? `${target}?${query}` : target,
    body,
    raw: RAW_BODIES[route.where],
    headers: route.requiresIdempotencyKey ? { [IDEMPOTENCY_HEADER]: randomUUID() } : undefined,
  };
}

const idsIn = (value: Value): readonly string[] => {
  if (value === UNSET) {
    return [];
  }
  return (typeof value === "string" ? [value] : value).filter((id) => ID_VALUE.test(id));
};

const isId = (value: Value) => idsIn(value).length > 0;

const replaceIds = (value: Value, replace: (id: string) => string): Value => {
  if (value === UNSET) {
    return value;
  }
  return typeof value === "string" ? replace(value) : value.map(replace);
};

const ghostOf = (id: string) => `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;

function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(shapeOf);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shapeOf(child)]));
  }
  return typeof value;
}

function sameAnswer(real: TestResponse, ghost: TestResponse, normalizedText: string) {
  if (real.status !== ghost.status) {
    return false;
  }
  if (real.status >= 400) {
    return normalizedText === ghost.text;
  }
  return JSON.stringify(shapeOf(real.json)) === JSON.stringify(shapeOf(ghost.json));
}

function isOfProducts(productIds: readonly unknown[] | undefined, { table, row }: Stored): boolean {
  if (!productIds) {
    return true;
  }
  if (table === "products") {
    return productIds.includes(row.id);
  }
  return !("product_id" in row) || row.product_id === null || productIds.includes(row.product_id);
}

function isVisible({ principal, visit }: Actor, stored: Stored): boolean {
  const { row } = stored;
  return (
    row.vendor_id === principal.vendorId &&
    (!("mode" in row) || row.mode === null || row.mode === principal.mode) &&
    (!("reseller_id" in row) || principal.resellerId === null || row.reseller_id === principal.resellerId) &&
    isOfProducts(visit ? [visit.productId] : principal.productIds, stored)
  );
}

const TEST_ONBOARDING_TABLES = new Set(["onboarding_progress", "first_verify_metrics"]);

function isWritable(actor: Actor, stored: Stored): boolean {
  const { row } = stored;
  if (!isVisible(actor, stored)) {
    return false;
  }
  const self = tenantUserId(actor.principal.vendorId, actor.principal.role ?? "owner");
  return (
    !actor.writesOnlyTestData ||
    row.mode === "test" ||
    row.user_id === self ||
    row.actor_id === self ||
    TEST_ONBOARDING_TABLES.has(stored.table) ||
    (stored.table === "cli_logins" && row.kind === "reauth" && row.requested_mode === "test")
  );
}

async function query<T extends Record<string, unknown>>(harness: Harness, text: SQL) {
  return [...(await harness.db.execute<T>(text))];
}

const TABLES_PER_SNAPSHOT_QUERY = 16;

async function inChunks<T>(tables: readonly Table[], read: (chunk: readonly Table[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < tables.length; start += TABLES_PER_SNAPSHOT_QUERY) {
    rows.push(...(await read(tables.slice(start, start + TABLES_PER_SNAPSHOT_QUERY))));
  }
  return rows;
}

async function storedRows(harness: Harness, tables: readonly Table[]): Promise<Stored[]> {
  const tenantTables = tables.filter(({ hasTenant }) => hasTenant);
  if (tenantTables.length === 0) {
    return [];
  }
  const rows = (
    await inChunks(tenantTables, (chunk) =>
      query<{ name: string; row: string }>(
        harness,
        sql.raw(
          chunk
            .map(
              ({ name }) => `select ${literal(name)} as name, row_to_json(t)::text as row from public.${quote(name)} t`,
            )
            .join(" union all "),
        ),
      ),
    )
  ).sort((a, b) => `${a.name}\u0000${a.row}`.localeCompare(`${b.name}\u0000${b.row}`, "en"));
  return rows.map(({ name, row }) => ({ table: name, row: JSON.parse(row) as Row, text: `${name}:${row}` }));
}

const rowIdOf = (row: Row): string | null => {
  if (typeof row.id === "string") {
    return row.id;
  }
  if (typeof row.kid === "string") {
    return row.kid;
  }
  return typeof row.reseller_id === "string" && typeof row.user_id === "string" ? row.user_id : null;
};

const idsOf = (rows: readonly Stored[]) => [
  ...new Set(
    rows.flatMap(({ row }) => {
      const id = rowIdOf(row);
      return id === null ? [] : [id];
    }),
  ),
];

function crossTenantLinks(rows: readonly Stored[]): string[] {
  const byId = new Map(rows.flatMap((stored) => (typeof stored.row.id === "string" ? [[stored.row.id, stored]] : [])));
  const pointed = (column: string, value: unknown): unknown[] => {
    if (column.endsWith("_ids") && Array.isArray(value)) {
      return value;
    }
    return column.endsWith("_id") && column !== "vendor_id" && column !== "reseller_id" ? [value] : [];
  };
  return rows.flatMap(({ table, row }) =>
    Object.entries(row).flatMap(([column, value]) =>
      pointed(column, value).flatMap((id) => {
        const target = typeof id === "string" ? byId.get(id) : undefined;
        if (!target) {
          return [];
        }
        const differs = (key: string) => key in row && key in target.row && row[key] !== target.row[key];
        return differs("vendor_id") || differs("mode") || differs("reseller_id")
          ? [`${table}.${column} of ${String(row.id)} points to ${target.table} ${id} of another tenant`]
          : [];
      }),
    ),
  );
}

async function tablesOf(harness: Harness): Promise<Table[]> {
  return query<Table>(harness, sql`select name, has_tenant as "hasTenant" from isolation.tables order by name`);
}

async function fingerprints(harness: Harness, tables: readonly Table[]): Promise<Map<string, string>> {
  const rows = await inChunks(tables, (chunk) =>
    query<{ name: string; hash: string | null }>(
      harness,
      sql.raw(
        chunk
          .map(
            ({ name }) =>
              `select ${literal(name)} as name, md5(string_agg(t::text, ',' order by t::text)) as hash from public.${quote(name)} t`,
          )
          .join(" union all "),
      ),
    ),
  );
  return new Map(rows.map(({ name, hash }) => [name, hash ?? ""]));
}

async function openEnvironmentOnNewProducts(source: Harness) {
  await query(
    source,
    sql.raw(`create trigger isolation_open_environment after insert on products for each row
      when (new.vendor_id = ${literal(vendorA)}) execute function isolation.open_environment()`),
  );
}

async function seedSource(source: Harness, seeds: readonly IsolationSeed[], actors: readonly Actor[]): Promise<Seeded> {
  const tables = await tablesOf(source);
  await query(source, sql`select isolation.load('{}')`);
  await query(source, sql`select isolation.record(true)`);
  try {
    await openEnvironmentOnNewProducts(source);
    await runIsolationSeeds(
      source.sql,
      seeds,
      SEEDED.map(({ label, principal }) => ({ label, tenant: { ...principal } })),
      source.sealForFixtures,
    );
    if (actors.includes(RELEASE_INSTANCE)) {
      await runIsolationSeeds(
        source.sql,
        [releaseInstanceSeed, floatingInstanceSeed],
        [{ label: RELEASE_INSTANCE.label, tenant: { ...RELEASE_INSTANCE.principal } }],
        source.sealForFixtures,
      );
    }
  } finally {
    await query(source, sql`drop trigger if exists isolation_open_environment on products`);
    await query(source, sql`select isolation.record(false)`);
  }
  const seededRows = await storedRows(source, tables);
  const probed = new Set(idsOf(seededRows));
  const order = await query<{ id: string; position: string }>(
    source,
    sql`select id, position from isolation.seed_order`,
  );
  const links = await query<{ child: string; parent: string; columns: string; refs: string }>(
    source,
    sql`select child, parent, columns, refs from isolation.links`,
  );
  const catalog: Catalog = {
    rows: seededRows,
    order: new Map(order.map(({ id, position }) => [id, Number(position)])),
    links: links.map(({ child, parent, columns, refs }) => ({
      child,
      parent,
      columns: JSON.parse(columns) as string[],
      refs: JSON.parse(refs) as string[],
    })),
  };
  const prepared = new Map<TestPrincipal, PreparedPrincipal>();
  for (const { principal } of actors) {
    prepared.set(principal, await source.preparePrincipal(principal));
  }
  const [dump] = await query<{ contents: string }>(source, sql`select isolation.dump()::text as contents`);
  const rows = await storedRows(source, tables);
  return { tables, rows, probed, catalog, prepared, dump: dump?.contents ?? "{}", visits: visitsOf(rows) };
}

async function workersFor(
  harnesses: readonly Harness[],
  seeded: Seeded,
  modules: readonly RouteModule[],
  { authz, policies = [] }: Options,
  signal: AbortSignal,
): Promise<Worker[]> {
  const traced = new Set([...ALL_POLICIES, ...policies].map(({ middleware }) => middleware));
  const workers = await allOf(
    harnesses.map(async (harness): Promise<Worker> => {
      await query(harness, sql`select isolation.load(${seeded.dump}::text::jsonb)`);
      await query(harness, sql`select isolation.snapshot()`);
      const trace = { policies: traced, handled: 0, policyRan: false, policyPassed: false, policyReadRequest: false };
      const observedModules = modules.map((module) => observed(module, trace));
      return {
        harness,
        slugs: slugsOf(seeded.rows),
        client: harness.withRoutes(observedModules, authz, harness.deps, seeded.prepared),
        tables: seeded.tables,
        baseline: await fingerprints(harness, seeded.tables),
        rows: seeded.rows,
        links: crossTenantLinks(seeded.rows),
        trace,
        signal,
      };
    }),
  );
  const [first] = workers;
  if (
    workers.some(({ baseline }) => seeded.tables.some(({ name }) => baseline.get(name) !== first?.baseline.get(name)))
  ) {
    throw new Error("the seeded rows differ between the isolation databases");
  }
  return workers;
}

async function allOf<T>(work: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(work);
  const failed = settled.find((result) => result.status === "rejected");
  if (failed) {
    throw failed.reason;
  }
  return settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}

async function restore(worker: Worker) {
  await query(worker.harness, sql`select isolation.restore()`);
}

interface Current {
  rows: readonly Stored[];
  changed: ReadonlySet<string>;
}

async function currentRows(worker: Worker): Promise<Current> {
  const dirty = await query<{ name: string }>(worker.harness, sql`select distinct name from isolation.dirty`);
  const changed = new Set(dirty.map(({ name }) => name));
  if (changed.size === 0) {
    return { rows: worker.rows, changed };
  }
  const fresh = await storedRows(
    worker.harness,
    worker.tables.filter(({ name }) => changed.has(name)),
  );
  return { rows: [...worker.rows.filter(({ table }) => !changed.has(table)), ...fresh], changed };
}

const linksOf = (worker: Worker, { rows, changed }: Current) =>
  changed.size === 0 ? worker.links : crossTenantLinks(rows);

const textsIn = (rows: readonly Stored[], changed: ReadonlySet<string>) =>
  rows
    .filter(({ table }) => changed.has(table))
    .map(({ text }) => text)
    .sort()
    .join("\n");

async function untrackedChanges(worker: Worker): Promise<string[]> {
  await restore(worker);
  const current = await fingerprints(worker.harness, worker.tables);
  return worker.tables.flatMap(({ name }) => (current.get(name) === worker.baseline.get(name) ? [] : [name]));
}

const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set(["authorization", "cookie", "origin", "marquekey-mode"]);

function watched<T extends object>(
  target: T,
  allowed: ReadonlySet<PropertyKey>,
  onRead: () => void,
  wrap: (key: PropertyKey, value: unknown) => unknown = (_key, value) => value,
): T {
  return new Proxy(target, {
    get: (object, key) => {
      if (!allowed.has(key)) {
        onRead();
      }
      const value = wrap(key, Reflect.get(object, key, object));
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

function credentialOnly(c: Context<AppEnv>, trace: Trace): Context<AppEnv> {
  const onRead = () => {
    trace.policyReadRequest = true;
  };
  const headerReader =
    (read: (name: string) => unknown) =>
    (name?: unknown): unknown => {
      if (typeof name !== "string" || !CREDENTIAL_HEADERS.has(name.toLowerCase())) {
        onRead();
      }
      return typeof name === "string" ? read(name) : undefined;
    };
  const headers = (target: Headers) =>
    watched(target, new Set(["get", "has"]), onRead, (key, value) => {
      if (key === "get") {
        return headerReader((name) => target.get(name));
      }
      return key === "has" ? headerReader((name) => target.has(name)) : value;
    });
  const raw = (target: Request) =>
    watched(target, new Set(["headers", "method"]), onRead, (key, value) =>
      key === "headers" && value instanceof Headers ? headers(value) : value,
    );
  const req = (target: HonoRequest) =>
    watched(target, new Set(["header", "method", "raw"]), onRead, (key, value) => {
      if (key === "header") {
        return headerReader((name) => target.header(name));
      }
      return key === "raw" && value instanceof Request ? raw(value) : value;
    });
  return watched(
    c,
    new Set(),
    () => {},
    (key, value) => (key === "req" && value instanceof HonoRequest ? req(value) : value),
  );
}

function traced(middleware: MiddlewareHandler<AppEnv>, trace: Trace): MiddlewareHandler<AppEnv> {
  if (!trace.policies.has(middleware)) {
    return middleware;
  }
  return async (c, next) => {
    trace.policyRan = true;
    await middleware(credentialOnly(c, trace), async () => {
      trace.policyPassed = true;
      await next();
    });
  };
}

function observed(module: RouteModule, trace: Trace): RouteModule {
  const registerRoutes = (app: App) => {
    const openapi = ((route, handler, hook) =>
      app.openapi(
        {
          ...route,
          middleware: [route.middleware ?? []].flat().map((middleware) => traced(middleware, trace)),
        },
        ((c, next) => {
          trace.handled += 1;
          return handler(c, next);
        }) as typeof handler,
        hook,
      )) as App["openapi"];
    module.registerRoutes(
      new Proxy(app, {
        get: (target, key) => {
          if (key === "openapi") {
            return openapi;
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    );
  };
  return { file: module.file, registerRoutes };
}

async function send(
  worker: Worker,
  actor: Actor,
  method: string,
  {
    target,
    body,
    raw,
    headers,
  }: { target: string; body: unknown; raw?: Uint8Array | undefined; headers?: Record<string, string> | undefined },
): Promise<Sent> {
  const { trace } = worker;
  worker.signal.throwIfAborted();
  const handledBefore = trace.handled;
  trace.policyRan = false;
  trace.policyPassed = false;
  trace.policyReadRequest = false;
  const response = actor.visit
    ? await worker.client.request(null, method, `http://${actor.visit.host}${target}`, body, {
        headers: {
          ...visitHeaders(actor.principal, actor.visit, visitCookie(worker, actor.principal, actor.visit.token)),
          ...headers,
        },
      })
    : await worker.client.request(actor.principal, method, target, body, {
        ...(raw === undefined ? {} : { raw }),
        ...(headers === undefined ? {} : { headers }),
      });
  return {
    response,
    handled: trace.handled - handledBefore,
    isRejectedByPolicy: trace.policyRan && !trace.policyPassed && !trace.policyReadRequest && response.status < 500,
  };
}

function attackFills(route: Route, seeded: Seeded, actor: Actor): Fills {
  const { rows, catalog } = seeded;
  const isWrite = route.method !== "get";
  const hiddenIds = new Set(
    idsOf(
      rows.filter(
        (stored) =>
          !isVisible(actor, stored) ||
          (isWrite &&
            !isWritable(actor, stored) &&
            !(READS_PRODUCT_ROW.has(route.where) && stored.table === "products")),
      ),
    ),
  );
  const isVictim = (value: Value) => idsIn(value).some((id) => hiddenIds.has(id));
  const own = catalog.rows.filter(({ row }) => !hiddenIds.has(rowIdOf(row) ?? ""));
  const found = fills(route, idsOf(catalog.rows), catalog, own, actor);
  return { ...found, all: found.all.filter((fill) => !fill.some(isId) || fill.some(isVictim)) };
}

async function skipFailure(
  worker: Worker,
  actor: Actor,
  route: Route,
  as: string,
  rejected: TestResponse,
  skipped: readonly Value[],
): Promise<string[]> {
  const request = requestFor(worker, route, skipped);
  const { response, isRejectedByPolicy } = await send(worker, actor, route.method, request);
  return isRejectedByPolicy && response.status === rejected.status && response.text === rejected.text
    ? []
    : [
        `${as} skipped its probes after a policy rejection (${rejected.status} ${rejected.text}), but ${request.target} answered ${response.status} ${response.text}`,
      ];
}

function skippedFill(batch: readonly Value[][], index: number, groupLast?: readonly Value[]) {
  const skipped = index === 0 && groupLast ? groupLast : batch.at(-1);
  return skipped && skipped !== batch[index] ? skipped : undefined;
}

async function attack(
  worker: Worker,
  rows: readonly Stored[],
  route: Route,
  actor: Actor,
  batch: readonly Value[][],
  groupLast?: readonly Value[],
): Promise<Outcome> {
  await restore(worker);
  const failures: string[] = [];
  let handled = 0;
  let isRejectedAtStart = false;
  const hiddenIds = new Set(idsOf(rows.filter((stored) => !isVisible(actor, stored))));
  const untouchable = rows.filter((stored) => !isWritable(actor, stored));
  const knownRows = new Set(rows.map(rowKeyOf));
  const as = `${route.where} as ${actor.label}`;
  const leftovers = new Set<string>();
  const settle = async () => {
    const current = await currentRows(worker);
    const { rows: after, changed } = current;
    const created = createdProducts(route, after, knownRows);
    const isTouched =
      textsIn(
        after.filter((stored) => !isWritable(actor, stored) && !isNewProductRow(stored, created, knownRows)),
        changed,
      ) !== textsIn(untouchable, changed);
    if (isTouched) {
      leftovers.add(`${as} changed rows it cannot ${actor.writesOnlyTestData ? "write" : "see"}`);
    }
    for (const link of linksOf(worker, current)) {
      leftovers.add(`${as} left ${link}`);
    }
  };
  const isolate = async () => {
    if (isIsolatedWrite(route)) {
      await settle();
      await restore(worker);
    }
  };
  for (const [index, fill] of batch.entries()) {
    const victims = fill.flatMap(idsIn).filter((id) => hiddenIds.has(id));
    const real = requestFor(worker, route, fill);
    const sent = await send(worker, actor, route.method, real);
    await isolate();
    const { response } = sent;
    handled += sent.handled;
    let isRejected = sent.isRejectedByPolicy;
    const normalize = (text: string) =>
      victims.reduce((out, id) => replaceSlug(worker, out.replaceAll(id, ghostOf(id)), id), text);
    const normalizedText = normalize(response.text);
    const shown = `${normalizedText} ${normalize(response.headers.get("location") ?? "")}`;
    const leaked = [...hiddenIds].filter((id) => shown.includes(id));
    if (leaked.length > 0) {
      failures.push(`${as} at ${real.target} revealed ${leaked.join(", ")}`);
    }
    if (response.status >= 500) {
      failures.push(`${as} at ${real.target} failed with ${response.status}`);
    }
    if (victims.length > 0) {
      const ghost = requestFor(
        worker,
        route,
        fill.map((value) => replaceIds(value, (id) => (hiddenIds.has(id) ? ghostOf(id) : id))),
      );
      const ghostSent = await send(worker, actor, route.method, ghost);
      await isolate();
      const ghostResponse = ghostSent.response;
      handled += ghostSent.handled;
      isRejected &&= ghostSent.isRejectedByPolicy;
      if (!sameAnswer(response, ghostResponse, normalizedText)) {
        failures.push(
          `${as} at ${real.target} answered ${response.status} ${response.text} but ${ghostResponse.status} ${ghostResponse.text} for an id that never existed`,
        );
      }
    }
    if (isRejected) {
      isRejectedAtStart = index === 0;
      const skipped = skippedFill(batch, index, groupLast);
      failures.push(...(skipped ? await skipFailure(worker, actor, route, as, response, skipped) : []));
      break;
    }
  }
  await settle();
  return { failures, leftovers: [...leftovers], isReached: false, handled, isRejectedAtStart };
}

function isPage(json: unknown): boolean {
  return typeof json === "object" && json !== null && ("items" in json || "data" in json);
}

const RELEASES_PATH = "/v1/instance/artifacts";
const LEASES_PATH = "/v1/instance/leases";

function controllerOf(route: Route, { visits }: Pick<Seeded, "visits">): Actor {
  const [visitor] = visits;
  if (isVisitRoute(route) && visitor) {
    return visitor;
  }
  if (route.path.startsWith(LEASES_PATH)) {
    return FLOATING_INSTANCE;
  }
  if (route.scope === "signed") {
    return route.path.startsWith(RELEASES_PATH) ? RELEASE_INSTANCE : INSTANCE;
  }
  if (ENVIRONMENT_ROUTES.has(route.where)) {
    return ENVIRONMENT;
  }
  if (RESELLER_ROUTES.has(route.where)) {
    return RESELLER;
  }
  return route.scope === "instance" ? OPERATOR : OWNER;
}

function controlFills(route: Route, seeded: Seeded): Fills {
  const { catalog } = seeded;
  const controller = controllerOf(route, seeded);
  const reach =
    route.scope === "instance" ? catalog.rows : catalog.rows.filter((stored) => isVisible(controller, stored));
  return fills(route, idsOf(reach), catalog, reach, controller);
}

async function control(
  worker: Worker,
  seeded: Seeded,
  route: Route,
  batch: readonly Value[][],
  groupLast?: readonly Value[],
  slotTableIds?: ReadonlySet<string>,
): Promise<Outcome> {
  await restore(worker);
  const { rows } = seeded;
  const controller = controllerOf(route, seeded);
  const leftovers = new Set<string>();
  const settle = async () => {
    for (const link of linksOf(worker, await currentRows(worker))) {
      leftovers.add(`${route.where} as ${controller.label} left ${link}`);
    }
  };
  const visibleIds = idsOf(rows.filter((stored) => isVisible(controller, stored)));
  let isReached = false;
  let handled = 0;
  let isRejectedAtStart = false;
  let isReachedWithSlotTable = false;
  const failures: string[] = [];
  for (const [index, fill] of batch.entries()) {
    const request = requestFor(worker, route, fill);
    const sent = await send(worker, controller, route.method, request);
    const fillIds = fill.flatMap((value, slot) => (route.slots[slot]?.choices === undefined ? idsIn(value) : []));
    isReachedWithSlotTable ||=
      sent.response.status < 400 && fillIds.length > 0 && fillIds.every((id) => slotTableIds?.has(id) === true);
    if (isIsolatedWrite(route)) {
      await settle();
      await restore(worker);
    }
    const { response } = sent;
    handled += sent.handled;
    if (response.status >= 500) {
      failures.push(`${route.where} as ${controller.label} at ${request.target} failed with ${response.status}`);
    }
    const isListing = route.method === "get" && isPage(response.json);
    isReached ||= isVisitRoute(route)
      ? isVisitReached(response)
      : response.status < 400 && (!isListing || visibleIds.some((id) => response.text.includes(id)));
    if (sent.isRejectedByPolicy) {
      isRejectedAtStart = index === 0;
      const skipped = skippedFill(batch, index, groupLast);
      const as = `${route.where} as ${controller.label}`;
      failures.push(...(skipped ? await skipFailure(worker, controller, route, as, response, skipped) : []));
      break;
    }
  }
  await settle();
  return { failures, leftovers: [...leftovers], isReached, isReachedWithSlotTable, handled, isRejectedAtStart };
}

async function anchorCheck(worker: Worker, route: Route, actor: Actor, anchored: readonly Value[][]): Promise<Outcome> {
  const failures: string[] = [];
  const leftovers = new Set<string>();
  let handled = 0;
  let isReached = false;
  let isRejected = false;
  let last = "";
  for (const fill of anchored) {
    await restore(worker);
    const request = requestFor(worker, route, fill);
    const sent = await send(worker, actor, route.method, request);
    const { status, text } = sent.response;
    handled += sent.handled;
    if (status >= 500) {
      failures.push(`${route.where} as ${actor.label} at ${request.target} failed with ${status}`);
    }
    isReached ||= status < 400;
    isRejected ||= sent.isRejectedByPolicy;
    const held = route.slots.flatMap((slot, index) =>
      isIdSlot(slot) && fill[index] !== UNSET ? [`${slot.name}=${String(fill[index])}`] : [],
    );
    last = `${held.join(", ")} answered ${status} ${text}`;
    for (const link of linksOf(worker, await currentRows(worker))) {
      leftovers.add(`${route.where} as ${actor.label} left ${link}`);
    }
  }
  await restore(worker);
  if (!isReached && !isRejected) {
    failures.push(
      `${route.where} is not anchored for ${actor.label}: its own rows ${last}, so the per-slot probes may stop before the attacked slot; seed consistent rows or add the route to FULL_PRODUCT_ROUTES`,
    );
  }
  return { failures, leftovers: [...leftovers], isReached: false, handled, isRejectedAtStart: false };
}

function batches(all: readonly Value[][]): Value[][][] {
  const out: Value[][][] = [];
  for (let start = 0; start === 0 || start < all.length; start += BATCH) {
    out.push(all.slice(start, start + BATCH));
  }
  return out;
}

function merge(outcomes: readonly Outcome[], notCovered?: string): string[] {
  const isReached = outcomes.some((outcome) => outcome.isReached);
  return [
    ...new Set([
      ...outcomes.flatMap(({ failures }) => failures),
      ...(notCovered && !isReached ? [notCovered] : []),
      ...outcomes.flatMap(({ leftovers }) => leftovers),
    ]),
  ];
}

const STOPPED: Outcome = { failures: [], leftovers: [], isReached: false, handled: 0, isRejectedAtStart: true };

async function runJobs(workers: readonly Worker[], jobs: readonly Job[], outcomes: Outcome[][], signal: AbortSignal) {
  const ordered = [...jobs].sort((left, right) => Number(left.batch > 0) - Number(right.batch > 0));
  const firsts = new Map<number, Promise<Outcome>>();
  const settle = new Map<number, (outcome: Outcome) => void>();
  for (const { group, batch } of jobs) {
    if (batch === 0) {
      firsts.set(group, new Promise((resolve) => settle.set(group, resolve)));
    }
  }
  let next = 0;
  let isStopped = false;
  await allOf(
    workers.map(async (worker) => {
      for (let index = next++; index < ordered.length && !isStopped && !signal.aborted; index = next++) {
        const job = ordered[index];
        const outcomesOfGroup = job ? outcomes[job.group] : undefined;
        if (!job || !outcomesOfGroup) {
          continue;
        }
        if (job.batch > 0 && (await firsts.get(job.group))?.isRejectedAtStart) {
          continue;
        }
        try {
          const outcome = await job.run(worker);
          outcomesOfGroup[job.batch] = outcome;
          if (job.batch === 0) {
            settle.get(job.group)?.(outcome);
          }
        } catch (error) {
          isStopped = true;
          for (const release of settle.values()) {
            release(STOPPED);
          }
          throw error;
        }
      }
    }),
  );
  signal.throwIfAborted();
}

const PROBING_ACTORS = [...ACTORS, OPERATOR, INSTANCE, RELEASE_INSTANCE, FLOATING_INSTANCE];

function notCoveredOf(route: Route): string | undefined {
  if (isVisitRoute(route)) {
    return Object.hasOwn(UNREACHED_VISIT_ROUTES, route.where)
      ? undefined
      : `${route.where} is not covered: the store of vendor A never reached it with the seeded data`;
  }
  return PROOF_ROUTES.has(route.where) ||
    Object.hasOwn(CLOUD_ONLY_ROUTES, route.where) ||
    Object.hasOwn(MULTIPART_ROUTES, route.where) ||
    Object.hasOwn(TOKEN_ROUTES, route.where) ||
    route.scope === "public" ||
    route.scope === "instance"
    ? undefined
    : `${route.where} is not covered: ${RESELLER_ROUTES.has(route.where) ? RESELLER.label : "vendor A"} never reached it with the seeded data`;
}

const activeRuns = new Set<Run>();

async function tracked<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const done = work(controller.signal);
  activeRuns.add({ controller, done });
  const [result] = await Promise.allSettled([done]);
  if (controller.signal.aborted) {
    return new Promise<T>(() => {});
  }
  if (result?.status === "rejected") {
    throw result.reason;
  }
  return done;
}

async function stopRuns() {
  const pending = [...activeRuns];
  activeRuns.clear();
  for (const { controller } of pending) {
    controller.abort();
  }
  await Promise.allSettled(pending.map(({ done }) => done));
}

function findIsolationViolations(
  harnesses: readonly Harness[],
  modules: readonly RouteModule[],
  seeds: readonly IsolationSeed[],
  options: Options = {},
): Promise<string[]> {
  return tracked(async (signal) => {
    const [source] = harnesses;
    if (!source) {
      return [];
    }
    const actors = options.actors ?? ACTORS.filter((actor) => actor !== OTHER_PRODUCT_KEY);
    const seeded = await seedSource(source, seeds, [...actors, OPERATOR, INSTANCE]);
    signal.throwIfAborted();
    return probeSeeded(harnesses, modules, seeded, { ...options, actors }, signal);
  });
}

function routesOf(harness: Harness, modules: readonly RouteModule[], options: Options = {}): Route[] {
  return vendorRoutes(harness.withRoutes(modules, options.authz), options.fullProduct ?? FULL_PRODUCT_ROUTES);
}

async function probeSeeded(
  harnesses: readonly Harness[],
  modules: readonly RouteModule[],
  seeded: Seeded,
  options: Options,
  signal: AbortSignal,
): Promise<string[]> {
  const [source] = harnesses;
  if (!source) {
    return [];
  }
  const { rows } = seeded;
  const groups: Group[] = [];
  const jobs: Job[] = [];
  const problems = new Set<string>();
  const addGroup = (
    route: Route,
    runs: ((worker: Worker) => Promise<Outcome>)[],
    notCovered?: string,
    untrimmed?: string,
  ) => {
    const group = groups.push({ route, notCovered, untrimmed }) - 1;
    jobs.push(...runs.map((run, batch) => ({ group, batch, run })));
  };
  const probed = routesOf(source, modules, options).filter(({ where }) => !options.probed || options.probed.has(where));
  for (const route of probed) {
    for (const actor of isVisitRoute(route) ? seeded.visits : (options.actors ?? ACTORS)) {
      const { all, anchored, problem } = attackFills(route, seeded, actor);
      if (problem) {
        problems.add(problem);
        continue;
      }
      addGroup(
        route,
        batches(all).map(
          (batch, number) => (worker) =>
            attack(worker, rows, route, actor, batch, number === 0 ? all.at(-1) : undefined),
        ),
      );
      if (anchored.length > 0 && SEEDED.includes(actor) && route.scope !== "public") {
        addGroup(route, [(worker) => anchorCheck(worker, route, actor, anchored)]);
      }
    }
    const { all, problem, trimmedTable } = controlFills(route, seeded);
    if (problem) {
      problems.add(problem);
      continue;
    }
    const slotTableIds =
      trimmedTable === undefined
        ? undefined
        : new Set(
            seeded.catalog.rows.flatMap(({ table, row }) => (table === trimmedTable ? [rowIdOf(row) ?? ""] : [])),
          );
    addGroup(
      route,
      batches(all).map(
        (batch, number) => (worker) =>
          control(worker, seeded, route, batch, number === 0 ? all.at(-1) : undefined, slotTableIds),
      ),
      notCoveredOf(route),
      trimmedTable === undefined
        ? undefined
        : `${route.where} probes its closed values with every id of ${trimmedTable} only, but ${controllerOf(route, seeded).label} never got less than 400 with an own ${trimmedTable} id; name its id slot in SLOT_TABLES or add the route to FULL_PRODUCT_ROUTES`,
    );
  }
  const outcomes = groups.map((): Outcome[] => []);
  const workers = await workersFor(harnesses.slice(0, jobs.length), seeded, modules, options, signal);
  signal.throwIfAborted();
  await runJobs(workers, jobs, outcomes, signal);
  const untracked = [...new Set((await allOf(workers.map(untrackedChanges))).flat())];
  if (untracked.length > 0) {
    throw new Error(`the probes changed ${untracked.join(", ")} without the restore noticing`);
  }
  const handled = new Map<string, number>();
  for (const [index, { route }] of groups.entries()) {
    const count = (outcomes[index] ?? []).reduce((sum, outcome) => sum + outcome.handled, 0);
    handled.set(route.where, (handled.get(route.where) ?? 0) + count);
  }
  const results = groups.flatMap(({ route, notCovered, untrimmed }, index) => {
    const isTrimReached = (outcomes[index] ?? []).some((outcome) => outcome.isReachedWithSlotTable);
    const found = [...merge(outcomes[index] ?? [], notCovered), ...(untrimmed && !isTrimReached ? [untrimmed] : [])];
    const isLastOfRoute = groups[index + 1]?.route !== route;
    return isLastOfRoute &&
      handled.get(route.where) === 0 &&
      !Object.hasOwn(MULTIPART_ROUTES, route.where) &&
      !Object.hasOwn(TOKEN_ROUTES, route.where)
      ? [...found, `${route.where} never reached its handler: every probe was rejected by its policy or its validation`]
      : found;
  });
  return [...problems, ...results];
}

const harnesses = useHarnesses("isolation", WORKERS, async (db) => {
  await db.execute(sql.raw(EXAMPLE_TABLES));
  await db.execute(sql.raw(RESTORE_SCHEMA));
});
let exampleSeeds: IsolationSeed[];

async function featureSeeds(): Promise<IsolationSeed[]> {
  return [...(await discoverIsolationSeeds()), { file: "infra/infra.isolation.ts", seed: seedInfra }];
}

beforeAll(async () => {
  exampleSeeds = await discoverIsolationSeeds(new URL("./testdata/isolation/", import.meta.url));
});

async function violationsWith(modules: readonly RouteModule[]) {
  return findIsolationViolations(harnesses, modules, exampleSeeds, { authz: EXAMPLE_AUTHZ });
}

afterEach(stopRuns, FEATURE_TIMEOUT);

function featureOf({ file }: RouteModule): string {
  const [first = "", second = ""] = file.split("/");
  return first === "enterprise" ? `${first}/${second}` : first;
}

const FEATURES = [...new Set(ROUTE_MODULES.map(featureOf))].sort().map((feature) => ({
  feature,
  modules: ROUTE_MODULES.filter((module) => featureOf(module) === feature),
}));

function sourceOf(): Harness {
  const [source] = harnesses;
  if (!source) {
    throw new Error("the isolation harnesses were not created");
  }
  return source;
}

describe("every registered route hides each tenant's data from the others with the seeds of every feature", () => {
  let featureSeeded: Seeded | undefined;
  beforeAll(async () => {
    const seeds = [...(await featureSeeds()), visitSeed, keyProductSeed];
    featureSeeded = await tracked(() => seedSource(sourceOf(), seeds, PROBING_ACTORS));
  }, FEATURE_TIMEOUT);
  afterAll(stopRuns, FEATURE_TIMEOUT);

  for (const { feature, modules } of FEATURES) {
    test(
      feature,
      async () => {
        const seeded = featureSeeded;
        if (!seeded) {
          throw new Error("the seeds of every feature did not load");
        }
        const probed = new Set(routesOf(sourceOf(), modules).map(({ where }) => where));
        const found = tracked((signal) => probeSeeded(harnesses, ROUTE_MODULES, seeded, { probed }, signal));
        expect(await found).toEqual([]);
      },
      FEATURE_TIMEOUT,
    );
  }

  test(
    "a new route that the seeds of every feature never reach fails as not covered",
    async () => {
      const seeded = featureSeeded;
      if (!seeded) {
        throw new Error("the seeds of every feature did not load");
      }
      const where = "GET /v1/widgets";
      const authz = { ...AUTHZ_MATRIX, "widgets.list": EXAMPLE_AUTHZ["widgets.list"] ?? {} };
      const options = { authz, probed: new Set([where]) };
      const modules = [...ROUTE_MODULES, widgetsRoutes()];
      const found = tracked((signal) => probeSeeded(harnesses, modules, seeded, options, signal));
      expect(await found).toEqual([`${where} is not covered: vendor A never reached it with the seeded data`]);
    },
    FEATURE_TIMEOUT,
  );

  test(
    "a store session of test mode is anonymous in live and a session of live is anonymous in test",
    async () => {
      const seeded = featureSeeded;
      if (!seeded) {
        throw new Error("the seeds of every feature did not load");
      }
      const failures = await tracked(async (signal) => {
        const [worker] = await workersFor(harnesses.slice(0, 1), seeded, ROUTE_MODULES, {}, signal);
        const visitOf = (label: string) => seeded.visits.find((visit) => visit.label === label);
        const test = visitOf(VISITORS[0]?.label ?? "");
        const live = visitOf(VISITORS[2]?.label ?? "");
        if (!worker || !test?.visit || !live?.visit) {
          throw new Error("the visits of vendor A in test and live were not seeded");
        }
        return [
          ...(await crossedSessionFailures(worker, { ...test, visit: test.visit }, { ...live, visit: live.visit })),
          ...(await crossedSessionFailures(worker, { ...live, visit: live.visit }, { ...test, visit: test.visit })),
        ];
      });
      expect(failures).toEqual([]);
    },
    FEATURE_TIMEOUT,
  );

  test(
    "a store route that ignores the host leaks to another vendor, another product and the other mode",
    async () => {
      const seeded = featureSeeded;
      if (!seeded) {
        throw new Error("the seeds of every feature did not load");
      }
      const authz = { ...AUTHZ_MATRIX, [LEAKY_ORDER_OPERATION]: {} };
      const options = { authz, probed: new Set([LEAKY_ORDER]) };
      const modules = [...ROUTE_MODULES, leakyStoreRoutes()];
      const found = await tracked((signal) => probeSeeded(harnesses, modules, seeded, options, signal));
      for (const { label } of VISITORS) {
        expect(found.some((v) => v.startsWith(`${LEAKY_ORDER} as ${label} at`) && v.endsWith("never existed"))).toBe(
          true,
        );
      }
    },
    FEATURE_TIMEOUT,
  );
});

test("the tests of each feature probe every route of the API exactly once", () => {
  const whereOf = (route: Route) => route.where;
  const all = routesOf(sourceOf(), ROUTE_MODULES).map(whereOf).sort();
  const split = FEATURES.flatMap(({ modules }) => routesOf(sourceOf(), modules).map(whereOf)).sort();
  expect(split).toEqual(all);
});

test(
  "every tenant table has rows of every seeded tenant after the seeds of every feature",
  async () => {
    const seeds = [...(await featureSeeds()), ...exampleSeeds];
    const { tables, rows } = await tracked(() => seedSource(sourceOf(), seeds, []));
    const unseeded = tables.flatMap(({ name, hasTenant }) => {
      const tenants = new Set(rows.filter(({ table }) => table === name).map(({ row }) => row.vendor_id));
      return hasTenant && !Object.hasOwn(UNSEEDED_TENANT_TABLES, name) && tenants.size < 2 ? [name] : [];
    });
    expect(unseeded).toEqual([]);
  },
  TEST_TIMEOUT,
);

test(
  "a vendor-wide write declared as confined to its mode fails for a CLI session limited to test",
  async () => {
    const domains = ROUTE_MODULES.filter(({ file }) => file.startsWith("domains/"));
    const authz = { ...AUTHZ_MATRIX, "domains.delete": { permission: "domains:manage", writes: "mode" as const } };
    const violations = await findIsolationViolations(harnesses, domains, await featureSeeds(), { authz });
    expect(violations).toEqual(["DELETE /v1/domains/{id} as CLI test only changed rows it cannot write"]);
  },
  TEST_TIMEOUT,
);

const LIVE_DENIED = "catalog_requires_live";
const VERIFIED_AT = new Date("2025-12-01T00:00:00Z");

const liveTermsSeed: IsolationSeed = {
  file: "live-terms/live-terms.isolation.ts",
  seed: async (base) => {
    if (base.tenant.resellerId !== null) {
      return;
    }
    const ctx = await seedSharedProduct(base);
    if (ctx.tenant.mode === "test") {
      await makeProductFeature(ctx);
      await makeProductLimit(ctx);
      await makeProductMetadataSchema(ctx);
      await makeProductHost(ctx, { mode: null });
      await makeProductHost(ctx, { mode: null, verifiedAt: VERIFIED_AT });
      return;
    }
    await makeProductHost(ctx);
    const plan = await makePlan(ctx);
    await makePlanEntitlement(ctx, { plan });
    await makeLicense(ctx, { plan, customer: await makeCustomer(ctx) });
  },
};

interface LiveAnchors {
  product: string;
  feature: string;
  limit: string;
  nullHost: string;
  verifiedHost: string;
  liveHost: string;
  licenses: string[];
}

interface Step {
  method: string;
  target: string;
  body?: unknown;
}

interface LiveWrite extends Step {
  where: string;
  setup: Step[];
}

function liveAnchors(rows: readonly Stored[]): LiveAnchors {
  const mine = (table: string, match: (row: Row) => boolean = () => true) =>
    rows.filter((stored) => stored.table === table && stored.row.vendor_id === vendorA && match(stored.row));
  const one = (table: string, match?: (row: Row) => boolean): Row => {
    const [first, ...rest] = mine(table, match);
    if (!first || rest.length > 0) {
      throw new Error(`the live terms seed did not leave exactly one ${table} row of vendor A`);
    }
    return first.row;
  };
  const idOf = (row: Row) => String(row.id);
  return {
    product: idOf(one("products")),
    feature: idOf(one("product_features")),
    limit: idOf(one("product_limits")),
    nullHost: idOf(one("product_hosts", (row) => row.mode === null && row.verified_at === null)),
    verifiedHost: String(one("product_hosts", (row) => row.mode === null && row.verified_at !== null).host),
    liveHost: idOf(one("product_hosts", (row) => row.mode === "live")),
    licenses: mine("licenses", (row) => row.mode === "live").map(({ row }) => idOf(row)),
  };
}

function liveWrites(anchors: LiveAnchors): LiveWrite[] {
  const product = `/v1/products/${anchors.product}`;
  const feature = `/v1/features/${anchors.feature}`;
  const limit = `/v1/limits/${anchors.limit}`;
  const write = (where: string, target: string, body?: unknown, setup: Step[] = []): LiveWrite => ({
    where,
    method: (where.split(" ")[0] ?? "").toLowerCase(),
    target,
    ...(body === undefined ? {} : { body }),
    setup,
  });
  const archived = (target: string): Step[] => [{ method: "post", target: `${target}/archive` }];
  return [
    write("POST /v1/products/{id}/features", `${product}/features`, { code: "isolation_live" }),
    write("PATCH /v1/features/{id}", feature, { sellable: false }),
    write("POST /v1/features/{id}/archive", `${feature}/archive`),
    write("POST /v1/features/{id}/unarchive", `${feature}/unarchive`, undefined, archived(feature)),
    write("POST /v1/products/{id}/limits", `${product}/limits`, { code: "isolation_seats", unit: "seats" }),
    write("PATCH /v1/limits/{id}", limit, { unit: "seats" }),
    write("POST /v1/limits/{id}/archive", `${limit}/archive`),
    write("POST /v1/limits/{id}/unarchive", `${limit}/unarchive`, undefined, archived(limit)),
    write("POST /v1/products/{id}/metadata-schemas", `${product}/metadata-schemas`, {
      schema: { type: "object", properties: { tier: { type: "string" } } },
    }),
    write("PUT /v1/products/{id}/catalog", `${product}/catalog`, {
      v: 1,
      features: [{ code: "isolation_imported" }],
      limits: [],
    }),
    write("PATCH /v1/products/{id}", product, { srcUrl: `https://${anchors.verifiedHost}` }),
    write("PATCH /v1/products/{id}", product, { customerNameInDocument: true }),
    write("PATCH /v1/products/{id}", product, { hostnameReporting: false }),
    write("PATCH /v1/products/{id}", product, { labelsReporting: false }),
    write("PATCH /v1/products/{id}", product, { name: "Renamed by a test credential" }),
    write("PATCH /v1/products/{id}", product, { defaultLocale: "es" }),
    write("POST /v1/products/{id}/archive", `${product}/archive`),
    write("POST /v1/products/{id}/unarchive", `${product}/unarchive`, undefined, archived(product)),
    write("POST /v1/products/{id}/hosts", `${product}/hosts`, { host: "isolation-both.example.test" }),
    write("POST /v1/products/{id}/hosts", `${product}/hosts`, { host: "isolation-live.example.test", mode: "live" }),
    write("POST /v1/product-hosts/{id}/check", `/v1/product-hosts/${anchors.nullHost}/check`),
    write("POST /v1/product-hosts/{id}/check", `/v1/product-hosts/${anchors.liveHost}/check`),
    write("DELETE /v1/product-hosts/{id}", `/v1/product-hosts/${anchors.nullHost}`),
    write("DELETE /v1/product-hosts/{id}", `/v1/product-hosts/${anchors.liveHost}`),
  ];
}

function liveDeniedRoutes(client: RouteClient): string[] {
  const doc = client.app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "isolation", version: "0" },
  }) as Document;
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operationId = item[method]?.operationId ?? "";
      const row = Object.hasOwn(AUTHZ_MATRIX, operationId) ? AUTHZ_MATRIX[operationId] : undefined;
      return row?.liveDenied === LIVE_DENIED ? [`${method.toUpperCase()} ${path}`] : [];
    }),
  );
}

async function liveState(worker: Worker, anchors: LiveAnchors): Promise<string> {
  const digests: string[] = [];
  for (const id of anchors.licenses) {
    const preview = await worker.client.request(LIVE.principal, "GET", `/v1/licenses/${id}/document`);
    if (preview.status !== 200) {
      throw new Error(`the live owner could not preview the license ${id}: ${preview.status} ${preview.text}`);
    }
    digests.push((preview.json as { termsDigest: string }).termsDigest);
  }
  const rows = await query<{ name: string; rows: string | null }>(
    worker.harness,
    sql`select 'products' as name, (select json_agg(t order by t.id)::text from products t
          where t.vendor_id = ${vendorA}) as rows
        union all select 'product_hosts', (select json_agg(t order by t.id)::text from product_hosts t
          where t.vendor_id = ${vendorA} and (t.mode is null or t.mode = 'live'))
        union all select 'product_features', (select json_agg(t order by t.id)::text from product_features t
          where t.vendor_id = ${vendorA})
        union all select 'product_limits', (select json_agg(t order by t.id)::text from product_limits t
          where t.vendor_id = ${vendorA})
        union all select 'product_metadata_schemas', (select json_agg(t order by t.id)::text
          from product_metadata_schemas t where t.vendor_id = ${vendorA})`,
  );
  return JSON.stringify({ digests, rows });
}

interface LiveCase {
  anchors: LiveAnchors;
  gated: ReadonlySet<string>;
}

function expectedRefusal(actor: Actor, write: LiveWrite, { anchors, gated }: LiveCase): string {
  if (actor.principal.mode === "test") {
    return write.target.includes(anchors.liveHost) ? "404 not_found" : `403 ${LIVE_DENIED}`;
  }
  return gated.has(write.where) ? `403 ${LIVE_DENIED}` : "403 forbidden";
}

async function liveWriteFailures(worker: Worker, live: LiveCase, write: LiveWrite): Promise<string[]> {
  const { anchors } = live;
  const as = (actor: Actor) =>
    `${write.method.toUpperCase()} ${write.target} ${JSON.stringify(write.body)} as ${actor.label}`;
  const attempt = async (actor: Actor) => {
    await restore(worker);
    for (const step of write.setup) {
      const done = await worker.client.request(LIVE.principal, step.method, step.target, step.body);
      if (done.status >= 400) {
        throw new Error(`the setup ${step.method} ${step.target} answered ${done.status} ${done.text}`);
      }
    }
    const before = await liveState(worker, anchors);
    const response = await worker.client.request(actor.principal, write.method, write.target, write.body);
    const isChanged = (await liveState(worker, anchors)) !== before;
    return { response, isChanged };
  };
  const failures: string[] = [];
  const control = await attempt(LIVE);
  if (control.response.status >= 400 || !control.isChanged) {
    failures.push(
      `${as(LIVE)} answered ${control.response.status} ${control.response.text} and did ${control.isChanged ? "" : "not "}change the live state, so the case proves nothing`,
    );
  }
  for (const actor of TEST_CREDENTIALS) {
    const { response, isChanged } = await attempt(actor);
    if (isChanged) {
      failures.push(`${as(actor)} changed the terms of a live license or a live attribute of the product`);
    }
    const code = (response.json as { code?: unknown } | undefined)?.code;
    const got = `${response.status} ${String(code)}`;
    const expected = expectedRefusal(actor, write, live);
    if (got !== expected) {
      failures.push(`${as(actor)} answered ${got}, not ${expected}`);
    }
  }
  await restore(worker);
  return failures;
}

test(
  "a test credential changes neither the terms_hash of live licenses nor a product attribute that is signed or applied in live",
  async () => {
    const seeded = await tracked(() => seedSource(sourceOf(), [liveTermsSeed], [LIVE, ...TEST_CREDENTIALS]));
    const anchors = liveAnchors(seeded.rows);
    const writes = liveWrites(anchors);
    const routes = new Set(routesOf(sourceOf(), ROUTE_MODULES).map(({ where }) => where));
    const failures = await tracked(async (signal) => {
      const [worker] = await workersFor(harnesses.slice(0, 1), seeded, ROUTE_MODULES, {}, signal);
      if (!worker) {
        throw new Error("the isolation harnesses were not created");
      }
      const gated = new Set(liveDeniedRoutes(worker.client));
      const found = [
        ...[...gated].flatMap((where) =>
          writes.some((write) => write.where === where) ? [] : [`${where} answers ${LIVE_DENIED} but has no case here`],
        ),
        ...writes.flatMap(({ where }) => (routes.has(where) ? [] : [`${where} is not a registered route`])),
      ];
      for (const write of writes) {
        found.push(...(await liveWriteFailures(worker, { anchors, gated }, write)));
      }
      return found;
    });
    expect(failures).toEqual([]);
  },
  TEST_TIMEOUT,
);

test("the isolation seeds of each feature are discovered without a central file", () => {
  expect(exampleSeeds.map(({ file }) => file)).toEqual([
    "licenses/licenses.isolation.ts",
    "widgets/widgets.isolation.ts",
  ]);
});

test(
  "example routes that filter by vendor, mode and reseller pass",
  async () => {
    const modules = [
      widgetsRoutes(),
      nestedRoutes(),
      licensesRoutes(),
      notesRoutes(),
      linksRoutes(),
      bundlesRoutes(),
      pairsRoutes(),
      searchRoutes(),
    ];
    expect(await violationsWith(modules)).toEqual([]);
  },
  TEST_TIMEOUT,
);

test(
  "a route that does not filter by vendor_id fails for vendor B",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ skip: "vendor" })]);
    expect(violations.some((v) => v.startsWith("GET /v1/widgets/{id} as vendor B"))).toBe(true);
    expect(violations.some((v) => v.startsWith("GET /v1/widgets as vendor B"))).toBe(true);
    expect(violations).toContain("DELETE /v1/widgets/{id} as vendor B changed rows it cannot see");
    expect(violations.every((v) => /as (vendor B|vendor A|CLI test only)/.test(v))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route with closed path values probes each value with foreign ids and catches a leak in any of them",
  async () => {
    expect(await violationsWith([viewsRoutes()])).toEqual([]);
    for (const view of WIDGET_VIEWS) {
      const violations = await violationsWith([viewsRoutes({ leaksIn: view })]);
      expect(
        violations.some((v) => v.startsWith(`GET /v1/widget-views/{view} as vendor B at /v1/widget-views/${view}?`)),
      ).toBe(true);
    }
  },
  TEST_TIMEOUT,
);

test(
  "a route whose id slot names another table than the one it reads fails instead of trimming its closed values",
  async () => {
    const violations = await violationsWith([viewsRoutes({ slot: "productId", leaksIn: "short" })]);
    expect(
      violations.some((v) =>
        v.startsWith("GET /v1/widget-views/{view} probes its closed values with every id of example_products only"),
      ),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route that does not filter by mode fails for live mode",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ skip: "mode" })]);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((v) => /as (live mode|environment|vendor A|CLI test only)/.test(v))).toBe(true);
    expect(violations.some((v) => v.includes("as live mode"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route that does not filter by reseller fails for reseller R",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ skip: "reseller" })]);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((v) => v.includes("as reseller R"))).toBe(true);
  },
  TEST_TIMEOUT,
);

async function widgetViolations(modules: readonly RouteModule[], options: Options = {}) {
  const widgets = exampleSeeds.filter(({ file }) => file.startsWith("widgets/"));
  return findIsolationViolations(harnesses, modules, widgets, { authz: EXAMPLE_AUTHZ, ...options });
}

const SEARCH = "GET /v1/widget-search";

const isSearchLeak = (v: string) => v.startsWith(`${SEARCH} as vendor B`) && v.endsWith("never existed");

test(
  "a leak that needs two foreign ids at once is caught only when the route opts in to the full product",
  async () => {
    expect((await widgetViolations([searchRoutes({ leaks: "both" })])).some(isSearchLeak)).toBe(false);
    const fullProduct = { [SEARCH]: "the widget filter is only checked when the product filter is set" };
    expect((await widgetViolations([searchRoutes({ leaks: "both" })], { fullProduct })).some(isSearchLeak)).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a leak in one optional filter is caught by the per-slot probes",
  async () => {
    expect((await widgetViolations([searchRoutes({ leaks: "widget" })])).some(isSearchLeak)).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route with two body ids that checks only the first leaks through the second",
  async () => {
    const violations = await violationsWith([pairsRoutes({ checksWidget: false })]);
    expect(violations.some((v) => v.startsWith("POST /v1/widget-pairs as vendor B"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "an id list that accepts one own id beside a foreign one fails",
  async () => {
    const violations = await violationsWith([bundlesRoutes({ checksWidgets: "any" })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widget-bundles as vendor B left widget_bundles.widget_ids")),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

const PAIRS = "POST /v1/widget-pairs";

test(
  "a write that consumes its anchor still has every per-slot probe start from the seeded rows",
  async () => {
    const violations = await violationsWith([pairsRoutes({ checksWidget: false, archivesCustomer: true })]);
    expect(violations.some((v) => v.startsWith(`${PAIRS} as vendor B`) && v.includes("never existed"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a business rule that rejects the anchors of one actor fails as not anchored for that actor",
  async () => {
    const violations = await violationsWith([pairsRoutes({ rejectsResellerCustomers: true })]);
    expect(violations.some((v) => v.startsWith(`${PAIRS} is not anchored for reseller R`))).toBe(true);
    expect(violations.some((v) => v.includes("not anchored for vendor B"))).toBe(false);
  },
  TEST_TIMEOUT,
);

test(
  "an actor without own rows in the table of a slot fails unless the route takes the full product",
  async () => {
    const onlyOwner: IsolationSeed = {
      file: "widget-pairs/widget-pairs.isolation.ts",
      seed: async (ctx) => {
        if (ctx.tenant.vendorId === vendorA && ctx.tenant.mode === "test" && ctx.tenant.resellerId === null) {
          await customerFactory(ctx);
        }
      },
    };
    const seeds = [...exampleSeeds.filter(({ file }) => file.startsWith("widgets/")), onlyOwner];
    const run = (fullProduct: Readonly<Record<string, string>> = {}) =>
      findIsolationViolations(harnesses, [pairsRoutes()], seeds, { authz: EXAMPLE_AUTHZ, fullProduct });
    expect(await run()).toContain(`${PAIRS}: no anchor for vendor B in example_customers (slot customerId)`);
    const full = await run({ [PAIRS]: "only vendor A has customers in this test" });
    expect(full.some((v) => v.includes("no anchor"))).toBe(false);
  },
  TEST_TIMEOUT,
);

test(
  "a policy whose rejection depends on its own state fails the check of the skipped probes",
  async () => {
    const policy = warmingPolicy(2);
    const violations = await findIsolationViolations(harnesses.slice(0, 1), [guardedRoutes(policy)], exampleSeeds, {
      authz: EXAMPLE_AUTHZ,
      policies: [policy],
    });
    expect(violations.some((v) => v.includes("skipped its probes after a policy rejection"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a nested route that only checks the parent product leaks the widget of another tenant",
  async () => {
    const violations = await violationsWith([nestedRoutes({ checksOnlyProduct: true })]);
    expect(violations.some((v) => v.startsWith("GET /v1/products/{productId}/widgets/{id} as vendor B"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route that answers 403 for an existing foreign id and 404 for a missing one reveals existence",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ foreign: "forbidden" })]);
    expect(violations.some((v) => v.includes("answered 403") && v.endsWith("for an id that never existed"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route whose 404 message differs for a foreign id reveals existence",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ foreign: "detail" })]);
    expect(violations.some((v) => v.includes("answered 404") && v.endsWith("for an id that never existed"))).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a write that answers 404 but still changes another tenant's rows fails",
  async () => {
    const violations = await violationsWith([widgetsRoutes({ skip: "everything", deleteAnswers404: true })]);
    expect(violations).toContain("DELETE /v1/widgets/{id} as vendor B changed rows it cannot see");
  },
  TEST_TIMEOUT,
);

test(
  "a body id that is not checked against the tenant fails with 500 or a different answer",
  async () => {
    const violations = await violationsWith([notesRoutes({ checksWidget: false })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widget-notes as vendor B") && v.includes("failed with 500")),
    ).toBe(true);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widget-notes as reseller R") && v.endsWith("never existed")),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "an id is a slot by its schema: a real id beside secret fields is probed and a key id named like one is not",
  async () => {
    const violations = await violationsWith([notesRoutes({ checksWidget: false, withSecrets: true })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widget-notes as vendor B") && v.includes("failed with 500")),
    ).toBe(true);
    expect(violations.some((v) => v.includes("AKIA"))).toBe(false);
  },
  TEST_TIMEOUT,
);

test(
  "a Location header that points to another tenant's row is a leak",
  async () => {
    const violations = await violationsWith([linksRoutes({ filters: false })]);
    expect(violations.some((v) => v.startsWith("POST /v1/widget-links as vendor B") && v.includes("revealed"))).toBe(
      true,
    );
  },
  TEST_TIMEOUT,
);

test(
  "a license of the vendor that points to a customer of a reseller fails",
  async () => {
    const violations = await violationsWith([licensesRoutes({ ignoresReseller: true })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/licenses as vendor A left example_licenses.customer_id")),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a row whose id array points to another tenant's row fails",
  async () => {
    const violations = await violationsWith([bundlesRoutes({ checksWidgets: false })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widget-bundles as vendor B left widget_bundles.widget_ids")),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

test("a route that the seeded data never reaches fails as not covered", async () => {
  const violations = await findIsolationViolations(harnesses, [widgetsRoutes()], [], { authz: EXAMPLE_AUTHZ });
  expect(violations).toEqual([
    "GET /v1/widgets is not covered: vendor A never reached it with the seeded data",
    "GET /v1/widgets/{id} is not covered: vendor A never reached it with the seeded data",
    "GET /v1/widgets/{id} never reached its handler: every probe was rejected by its policy or its validation",
    "DELETE /v1/widgets/{id} is not covered: vendor A never reached it with the seeded data",
    "DELETE /v1/widgets/{id} never reached its handler: every probe was rejected by its policy or its validation",
  ]);
});

test(
  "a route that requires an Idempotency-Key is reached and its leak fails",
  async () => {
    expect(await violationsWith([retriesRoutes()])).toEqual([]);
    const violations = await violationsWith([retriesRoutes({ checksTenant: false })]);
    expect(
      violations.some((v) => v.startsWith("POST /v1/widgets/{id}/retry as vendor B") && v.endsWith("never existed")),
    ).toBe(true);
  },
  TEST_TIMEOUT,
);

test(
  "a route whose every probe is rejected before its handler fails as never reached",
  async () => {
    const violations = await violationsWith([bundlesRoutes({ minimum: 3 })]);
    expect(violations).toContain(
      "POST /v1/widget-bundles never reached its handler: every probe was rejected by its policy or its validation",
    );
  },
  TEST_TIMEOUT,
);
