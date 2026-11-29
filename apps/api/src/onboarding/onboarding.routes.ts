import { z } from "@hono/zod-openapi";
import { ONBOARDING_POSITIONS, ONBOARDING_STEPS } from "@marquekey/db/onboarding";
import { SALE_MODES } from "@marquekey/db/products";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, idSchema, json, problemResponses } from "../infra/http.ts";
import { SLUG } from "../infra/product-slug.ts";
import { License } from "../licenses/licenses.schemas.ts";
import { openFirstVerifyStream } from "./onboarding.first-verify.stream.ts";
import { getOnboarding, saveStep, skipStep } from "./onboarding.service.ts";
import { buildSnippet } from "./onboarding.snippet.ts";
import { catalogTemplates, templateView } from "./onboarding.templates.ts";
import { upsertTestLicense } from "./onboarding.test-license.ts";

const SNIPPET_LANGUAGES = ["typescript", "go"] as const;
const SNIPPET_KINDS = ["server", "cli", "desktop", "react"] as const;

const CODE = z.string().min(1).max(64);

const Step = z.enum(ONBOARDING_STEPS);
const StepParam = z.object({ step: Step });

const Progress = z
  .object({
    id: z.string().nullable(),
    step: z.enum(ONBOARDING_POSITIONS),
    skipped: z.array(Step),
    template: z.string().nullable(),
    testLicenseId: z.string().nullable(),
    product: z
      .object({
        id: z.string(),
        slug: z.string(),
        name: z.string(),
        saleMode: z.enum(SALE_MODES),
        wentLiveAt: z.string().nullable(),
      })
      .nullable(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    hasCompleted: z.boolean(),
  })
  .openapi("OnboardingProgress");

const StepResult = z
  .object({
    progress: Progress,
    skippedSwitches: z.array(z.object({ switch: z.string(), missing: z.array(z.string()) })),
  })
  .openapi("OnboardingStepResult");

const Template = z
  .object({
    id: z.string(),
    names: z.record(z.string(), z.string()),
    descriptions: z.record(z.string(), z.string()),
    features: z.array(z.object({ code: z.string(), labels: z.record(z.string(), z.string()) })),
    limits: z.array(
      z.object({ code: z.string(), unit: z.string().nullable(), labels: z.record(z.string(), z.string()) }),
    ),
    hasMetadataSchema: z.boolean(),
    suggestedPlan: z.object({
      code: z.string(),
      names: z.record(z.string(), z.string()),
      features: z.array(z.string()),
      limits: z.record(z.string(), z.number()),
    }),
  })
  .openapi("OnboardingTemplate");

const CatalogItem = z.strictObject({
  code: CODE,
  label: z.string().trim().min(1).max(100).optional(),
  unit: z.string().trim().min(1).max(32).optional(),
});

const PlanInput = z.strictObject({
  slug: SLUG,
  name: z.string().trim().min(1).max(120),
  features: z.array(CODE).max(256).optional(),
  limits: z.record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).optional(),
  maxActivations: z.number().int().min(1).optional(),
  documentSeconds: z.number().int().min(1).optional(),
  graceSeconds: z.number().int().min(0).optional(),
  monthlyAmount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
});

const get = defineRoute({
  method: "get",
  path: "/v1/onboarding",
  operationId: "onboarding.get",
  policy: requireCredential,
  request: { query: z.object({ product: idSchema().optional() }) },
  responses: { 200: json(Progress), ...problemResponses },
});

const templates = defineRoute({
  method: "get",
  path: "/v1/onboarding/templates",
  operationId: "onboarding.templates",
  policy: requireCredential,
  responses: {
    200: json(z.object({ templates: z.array(Template) }).openapi("OnboardingTemplates")),
    ...problemResponses,
  },
});

const save = defineRoute({
  method: "post",
  path: "/v1/onboarding/steps/{step}",
  operationId: "onboarding.saveStep",
  policy: requireCredential,
  request: {
    params: StepParam,
    ...body(
      z
        .strictObject({
          name: z.string().trim().min(1).max(100).optional(),
          slug: SLUG.optional(),
          template: CODE.optional(),
          features: z.array(CatalogItem).max(256).optional(),
          limits: z.array(CatalogItem).max(256).optional(),
          plans: z.array(PlanInput).min(1).max(20).optional(),
          saleMode: z.enum(SALE_MODES).optional(),
          confirmStripeEmails: z.boolean().optional(),
        })
        .openapi("OnboardingStepInput", { example: { name: "Acme Server", slug: "acme-server" } }),
    ),
  },
  responses: { 200: json(StepResult), ...problemResponses },
});

const skip = defineRoute({
  method: "post",
  path: "/v1/onboarding/skip/{step}",
  operationId: "onboarding.skipStep",
  policy: requireCredential,
  request: { params: StepParam },
  responses: { 200: json(StepResult), ...problemResponses },
});

const Snippet = z
  .object({
    mode: z.enum(["test", "live"]),
    language: z.enum(SNIPPET_LANGUAGES),
    kind: z.enum(SNIPPET_KINDS),
    code: z.string(),
    server: z.string(),
    publicKeys: z.object({ test: z.string().nullable(), live: z.string().nullable() }),
  })
  .openapi("OnboardingSnippet", {
    description: "The code never carries a license key: test mode leaves the {{licenseKey}} marker.",
  });

const snippet = defineRoute({
  method: "get",
  path: "/v1/onboarding/snippet",
  operationId: "onboarding.snippet",
  policy: requireCredential,
  request: {
    query: z.object({
      product: idSchema(),
      lang: z.enum(SNIPPET_LANGUAGES).default("typescript"),
      kind: z.enum(SNIPPET_KINDS).default("server"),
    }),
  },
  responses: { 200: json(Snippet), ...problemResponses },
});

const TestLicense = z
  .object({ license: License, licenseKey: z.string(), isRotated: z.boolean() })
  .openapi("OnboardingTestLicenseOneTimeSecret", { description: "The key is shown only in this response." });

const testLicense = defineRoute({
  method: "post",
  path: "/v1/onboarding/test-license",
  operationId: "onboarding.testLicense",
  policy: requireCredential,
  secrets: ["licenseKey"],
  summary: "Create the test license of a product, or rotate its key when it already exists",
  request: body(z.strictObject({ productId: idSchema() }).openapi("OnboardingTestLicenseInput")),
  responses: { 200: json(TestLicense), ...problemResponses },
});

const firstVerifyStream = defineRoute({
  method: "get",
  path: "/v1/onboarding/first-verify/stream",
  operationId: "onboarding.firstVerifyStream",
  policy: requireCredential,
  summary: "Server-sent events: waiting, then first_verify with elapsedSeconds when the first test activation arrives",
  request: { query: z.object({ product: idSchema() }) },
  responses: {
    200: { description: "Event stream", content: { "text/event-stream": { schema: z.string() } } },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) =>
    c.json(await getOnboarding(c.var.deps, currentPrincipal(c), c.req.valid("query").product), 200),
  );
  app.openapi(templates, (c) => c.json({ templates: catalogTemplates().map(templateView) }, 200));
  app.openapi(save, async (c) =>
    c.json(await saveStep(c.var.deps, currentPrincipal(c), c.req.valid("param").step, c.req.valid("json")), 200),
  );
  app.openapi(skip, async (c) =>
    c.json(await skipStep(c.var.deps, currentPrincipal(c), c.req.valid("param").step), 200),
  );
  app.openapi(snippet, async (c) => {
    const query = c.req.valid("query");
    return c.json(
      await buildSnippet(c.var.deps, currentPrincipal(c), {
        productId: query.product,
        language: query.lang,
        kind: query.kind,
      }),
      200,
    );
  });
  app.openapi(testLicense, async (c) =>
    c.json(await upsertTestLicense(c.var.deps, currentPrincipal(c), c.req.valid("json").productId), 200),
  );
  app.openapi(firstVerifyStream, async (c) =>
    c.body(
      await openFirstVerifyStream(c.var.deps, currentPrincipal(c), c.req.valid("query").product, c.req.raw.signal),
      200,
      { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
    ),
  );
}
