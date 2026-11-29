import { z } from "@hono/zod-openapi";
import {
  activateResponseSchema,
  trialClaimBodySchema,
  trialRequestBodySchema,
  trialRequestCreatedSchema,
} from "@marquekey/contracts/instance";
import { jktSchema, type LiveOrTest, liveOrTestSchema } from "@marquekey/contracts/primitives";
import { TRIAL_SOURCES } from "@marquekey/db/trials";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { currentPrincipal, PUBLIC } from "../infra/authz.ts";
import type { App, AppEnv } from "../infra/context.ts";
import { requestedModeOf, siteHostOf } from "../infra/host-routing.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  instanceBody,
  json,
  PageQuery,
  page,
  problemResponses,
} from "../infra/http.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import { claimInstanceTrial } from "./trials.claim.ts";
import { convertTrial, createSalesTrial, extendTrialBySales, listTrials } from "./trials.dashboard.ts";
import { requireVendorTeam } from "./trials.policies.ts";
import { createInstanceTrialRequest, lookupTrialRequest } from "./trials.requests.ts";
import { extendOwnTrial, listOwnTrials, startStoreTrial, trialAvailability } from "./trials.store.ts";

const INSTANCE = ["instance"];
const CLAIM_EXAMPLE = "eyJhbGciOiJFZERTQSIsInR5cCI6InRyaWFsLWNsYWltK2p3dCJ9.e30.c2lnbmF0dXJl";
const SLUG = z.string().min(1).max(63).openapi({ example: "my-product" });
const REQUEST_ID = z.string().min(1).max(64).openapi({ example: "trq_3q2-7wEVR0xQK6mU2b5f9A" });
const MAX_EXTENSION_SECONDS = 730 * 86_400;

const Trial = z
  .object({
    id: z.string(),
    productId: z.string(),
    licenseId: z.string(),
    customerId: z.string(),
    source: z.enum(TRIAL_SOURCES),
    instance: z.string().nullable(),
    endsAt: z.string(),
    selfExtendedAt: z.string().nullable(),
    salesExtendedSeconds: z.number().int(),
    convertedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Trial");

const StartedTrial = z
  .object({ trialId: z.string(), licenseId: z.string(), endsAt: z.string(), returnUrl: z.string().nullable() })
  .openapi("StoreTrial");

const ExtendedTrial = z
  .object({ trialId: z.string(), licenseId: z.string(), endsAt: z.string() })
  .openapi("StoreTrialExtended");

const OwnTrial = z
  .object({
    id: z.string(),
    licenseId: z.string(),
    endsAt: z.string(),
    convertedAt: z.string().nullable(),
    selfExtendedAt: z.string().nullable(),
    extensionDays: z.number().int(),
    canExtend: z.boolean(),
  })
  .openapi("StoreOwnTrial");

const TrialAvailability = z
  .object({ available: z.boolean(), days: z.number().int().nullable(), url: z.string().nullable() })
  .openapi("TrialAvailability");

const TrialKeyOneTimeSecret = z
  .object({ trial: Trial, licenseKey: z.string() })
  .openapi("TrialKeyOneTimeSecret", { description: "The key is shown only in this response." });

const storeTrial = defineRoute({
  method: "post",
  path: "/v1/store/{slug}/trials",
  operationId: "store.startTrial",
  policy: PUBLIC,
  description:
    "Starts a trial for the signed-in customer: from the store, or for the instance of the trial request requestId (the id in the fragment of the URL that POST /v1/instance/trial/requests answered). The request is used up when the trial starts; sending the same requestId again, or a new request of the same instance before the claim, answers the same trial with 200. 404 trial_request_not_found when the request does not exist or has expired.",
  secrets: ["requestId"],
  request: {
    params: z.object({ slug: SLUG }),
    ...body(
      z
        .strictObject({
          requestId: REQUEST_ID.optional(),
          customerId: idSchema().optional(),
          companyName: z.string().trim().min(1).max(200).optional(),
        })
        .openapi("StoreTrialInput", { example: { customerId: "cus_01J..." } }),
    ),
  },
  responses: {
    200: json(StartedTrial, "The same unclaimed trial"),
    201: json(StartedTrial, "Started"),
    ...problemResponses,
  },
});

const extendOwn = defineRoute({
  method: "post",
  path: "/v1/store/trials/{id}/extend",
  operationId: "store.extendTrial",
  policy: PUBLIC,
  description:
    "Extends a trial of a company of the signed-in customer once, by the trials.selfExtensionDays setting, while it runs or for trials.selfExtensionWindowDays after it ended.",
  request: { params: IdParam },
  responses: { 200: json(ExtendedTrial), ...problemResponses },
});

const listOwn = defineRoute({
  method: "get",
  path: "/v1/store/trials",
  operationId: "store.trials",
  policy: PUBLIC,
  description:
    "The trials of the companies the signed-in customer manages, with whether each can still be extended by them and by how many days.",
  responses: { 200: json(z.object({ data: z.array(OwnTrial) }).openapi("StoreOwnTrials")), ...problemResponses },
});

const availability = defineRoute({
  method: "get",
  path: "/v1/public/products/{slug}/trial",
  operationId: "publicProducts.trial",
  policy: PUBLIC,
  description:
    "Whether the product offers a trial in a mode: available when its store and its trials are on. The product is its slug or its id within the vendor of the host. url is the trial page of the store.",
  request: {
    params: z.object({ slug: SLUG }),
    query: z.object({ mode: liveOrTestSchema.optional() }),
  },
  responses: { 200: json(TrialAvailability), ...problemResponses },
});

const TrialRequestInput = trialRequestBodySchema.openapi("TrialRequestInput", {
  example: { request: CLAIM_EXAMPLE, mode: "live" },
});

const TrialRequestCreated = trialRequestCreatedSchema.openapi("TrialRequestCreated", {
  example: { url: "https://store.example.com/my-product/trial#id=trq_3q2-7wEVR0xQK6mU2b5f9A" },
});

const TrialRequestLookup = z
  .object({ returnHost: z.string(), hasEmail: z.boolean() })
  .openapi("TrialRequestLookup", { example: { returnHost: "panel.example.com", hasEmail: true } });

const requestTrial = defineRoute({
  method: "post",
  path: "/v1/instance/trial/requests",
  operationId: "instance.requestTrial",
  policy: PUBLIC,
  tags: INSTANCE,
  description:
    "Keeps a trial request of the instance (trial-request+jwt) for trials.requestMaxAgeMinutes and answers the trial page of the store with a short id in the fragment. mode is the mode of the store. 404 trials_disabled when the store or its trials are off in that mode.",
  request: { ...instanceBody(TrialRequestInput) },
  responses: { 201: json(TrialRequestCreated, "Kept"), ...problemResponses },
});

const lookupRequest = defineRoute({
  method: "post",
  path: "/v1/store/{slug}/trial-requests/lookup",
  operationId: "store.lookupTrialRequest",
  policy: PUBLIC,
  secrets: ["id"],
  description:
    "What the trial page shows of a trial request of this store: the host of its return address and whether it brings an email. Reading does not use it up. 404 trial_request_not_found when it does not exist, has expired or belongs to another store.",
  request: {
    params: z.object({ slug: SLUG }),
    ...body(
      z
        .strictObject({ id: REQUEST_ID })
        .openapi("TrialRequestLookupInput", { example: { id: "trq_3q2-7wEVR0xQK6mU2b5f9A" } }),
    ),
  },
  responses: { 200: json(TrialRequestLookup), ...problemResponses },
});

const claim = defineRoute({
  method: "post",
  path: "/v1/instance/trial/claim",
  operationId: "instance.claimTrial",
  policy: PUBLIC,
  tags: INSTANCE,
  description:
    "Gives the instance the license document of the trial it requested, signed with trial-claim+jwt. 404 trial_pending until the trial exists.",
  request: { ...instanceBody(trialClaimBodySchema.openapi("TrialClaimInput", { example: { claim: CLAIM_EXAMPLE } })) },
  responses: { 200: json(activateResponseSchema.openapi("TrialClaimed")), ...problemResponses },
});

const list = defineRoute({
  method: "get",
  path: "/v1/trials",
  operationId: "trials.list",
  policy: requireVendorTeam,
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(Trial)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/trials",
  operationId: "trials.create",
  policy: requireVendorTeam,
  secrets: ["licenseKey"],
  description:
    "Starts a trial of the product for a customer with the trial plan and duration of the store. With instance (the instance id the product shows), the key only activates that instance.",
  request: body(
    z
      .strictObject({ productId: idSchema(), customerId: idSchema(), instance: jktSchema.optional() })
      .openapi("TrialInput", { example: { productId: "prod_01J...", customerId: "cus_01J..." } }),
  ),
  responses: { 201: json(TrialKeyOneTimeSecret), ...problemResponses },
});

const extend = defineRoute({
  method: "post",
  path: "/v1/trials/{id}/extend",
  operationId: "trials.extend",
  policy: requireVendorTeam,
  description:
    "Sales extension from the later of now and the end of the trial. 422 trial_extension_limit past trials.salesMaxExtensionDays in total, with the seconds that remain.",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ seconds: z.number().int().min(1).max(MAX_EXTENSION_SECONDS) })
        .openapi("TrialExtension", { example: { seconds: 1_209_600 } }),
    ),
  },
  responses: { 200: json(Trial), ...problemResponses },
});

const convert = defineRoute({
  method: "post",
  path: "/v1/trials/{id}/convert",
  operationId: "trials.convert",
  policy: requireVendorTeam,
  description:
    "Converts the trial to a sales license with the same key and activations: the plan sets the term, and a fixed term ends at contractEndsAt or at the end of the trial.",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ planId: idSchema(), contractEndsAt: z.iso.datetime({ offset: true }).optional() })
        .openapi("TrialConversion", { example: { planId: "plan_01J...", contractEndsAt: "2027-01-01T00:00:00Z" } }),
    ),
  },
  responses: { 200: json(Trial), ...problemResponses },
});

function storeRequest(c: Context<AppEnv>) {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    origin: c.req.header("origin"),
    ip: c.var.clientIp,
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
  };
}

export function registerRoutes(app: App) {
  app.openapi(storeTrial, async (c) => {
    const request = { ...storeRequest(c), slug: c.req.valid("param").slug };
    const result = await startStoreTrial(c.var.deps, request, c.req.valid("json"));
    return c.json(result.body, result.isCreated ? 201 : 200);
  });
  app.openapi(extendOwn, async (c) =>
    c.json(await extendOwnTrial(c.var.deps, storeRequest(c), c.req.valid("param").id), 200),
  );
  app.openapi(listOwn, async (c) => c.json(await listOwnTrials(c.var.deps, storeRequest(c)), 200));
  app.openapi(availability, async (c) =>
    c.json(
      await trialAvailability(c.var.deps, {
        host: new URL(c.req.url).host,
        hostname: siteHostOf(c),
        product: c.req.valid("param").slug,
        mode: requestedModeOf(c, c.req.valid("query").mode),
      }),
      200,
    ),
  );
  app.openapi(requestTrial, async (c) => {
    const input = c.req.valid("json");
    const created = await createInstanceTrialRequest(c.var.deps, {
      ...input,
      host: new URL(c.req.url).host,
      hostname: siteHostOf(c),
      ip: c.var.clientIp,
    });
    return c.json(created, 201);
  });
  app.openapi(lookupRequest, async (c) => {
    const request = { ...storeRequest(c), slug: c.req.valid("param").slug };
    return c.json(await lookupTrialRequest(c.var.deps, request, c.req.valid("json").id), 200);
  });
  app.openapi(claim, async (c) => {
    const result = await claimInstanceTrial(c.var.deps, {
      claim: c.req.valid("json").claim,
      host: new URL(c.req.url).hostname,
      ip: c.var.clientIp,
    });
    c.set("instance", result.caller);
    return c.json(result.body, 200);
  });
  app.openapi(list, async (c) => c.json(await listTrials(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) =>
    c.json(await createSalesTrial(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(extend, async (c) =>
    c.json(
      await extendTrialBySales(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").seconds),
      200,
    ),
  );
  app.openapi(convert, async (c) =>
    c.json(await convertTrial(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
}
