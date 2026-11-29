import { createRoute, type RouteConfig, z } from "@hono/zod-openapi";
import { cursorSchema, pageSchema } from "@marquekey/contracts/primitives";
import { problemSchema } from "@marquekey/contracts/problem";
import type { CAPABILITIES } from "@marquekey/platform/capabilities";
import { docUrlOf } from "@marquekey/platform/entries";
import { ERRORS } from "@marquekey/platform/errors";
import { json, problemResponsesOf } from "@marquekey/platform/openapi";
import type { Context, MiddlewareHandler } from "hono";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import type { Policy } from "./authz.ts";
import type { AppEnv } from "./context.ts";
import type { AppError, ErrorCode } from "./errors.ts";
import { translate } from "./i18n.ts";
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_MAX_LENGTH, idempotency, requireIdempotencyKey } from "./idempotency.ts";

export const OPERATION_ID = /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/;

const BODY_TARGETS: ReadonlySet<string> = new Set(["json", "form"]);

export function settingOfIssues(target: string, issues: readonly { path: readonly PropertyKey[] }[]) {
  if (!BODY_TARGETS.has(target) || issues.some((issue) => issue.path.length === 0)) {
    return undefined;
  }
  const paths = new Set(issues.map((issue) => issue.path.map(String).join(".")));
  const [path] = paths;
  return paths.size === 1 ? path : undefined;
}

export function issuesErrorCode(issues: readonly { code: string; params?: unknown }[]): ErrorCode {
  for (const issue of issues) {
    const code = (issue.params as { errorCode?: unknown } | undefined)?.errorCode;
    if (issue.code === "custom" && typeof code === "string" && Object.hasOwn(ERRORS, code)) {
      return code as ErrorCode;
    }
  }
  return "invalid_request";
}

export function problemBody(err: AppError, locale: AppEnv["Variables"]["locale"]) {
  const entry = ERRORS[err.code];
  return {
    ...err.extra,
    code: err.code,
    message: err.render(locale),
    docUrl: docUrlOf(entry),
    nextStep: translate(locale, err.nextStep ?? entry.nextStep),
  };
}

const SCIM_PATH = /^\/scim\//;

function scimProblem(c: Context, err: AppError, locale: AppEnv["Variables"]["locale"]) {
  const status = err.status ?? ERRORS[err.code].status;
  const scimType = typeof err.extra?.scimType === "string" ? err.extra.scimType : undefined;
  const headers: Record<string, string> = { "content-type": "application/scim+json" };
  if (typeof err.extra?.retryAfter === "number") {
    headers["retry-after"] = String(err.extra.retryAfter);
  }
  return c.body(
    JSON.stringify({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: String(status),
      ...(scimType || status === 400 ? { scimType: scimType ?? "invalidValue" } : {}),
      detail: err.render(locale),
    }),
    status,
    headers,
  );
}

export function problem(c: Context, err: AppError) {
  const locale = (c as Context<AppEnv>).var.locale ?? "en";
  if (SCIM_PATH.test(c.req.path)) {
    return scimProblem(c, err, locale);
  }
  return c.body(JSON.stringify(problemBody(err, locale)), err.status ?? ERRORS[err.code].status, {
    "content-type": "application/problem+json",
    ...(typeof err.extra?.retryAfter === "number" ? { "retry-after": String(err.extra.retryAfter) } : {}),
  });
}

export type Capability = keyof typeof CAPABILITIES;

const IdempotencyHeaders = z.object({
  [IDEMPOTENCY_HEADER]: z.string().min(1).max(IDEMPOTENCY_KEY_MAX_LENGTH).optional(),
});

const RequiredIdempotencyHeaders = z.object({
  [IDEMPOTENCY_HEADER]: z.string().min(1).max(IDEMPOTENCY_KEY_MAX_LENGTH),
});

function createsResource(config: { method: string; responses: RouteConfig["responses"] }): boolean {
  return config.method === "post" && Object.hasOwn(config.responses, 201);
}

export function defineRoute<
  P extends string,
  R extends Omit<RouteConfig, "path" | "operationId" | "middleware"> & {
    path: P;
    operationId: string;
    policy: Policy;
    capability?: Capability;
    whenLocked?: "closed" | "open";
    secrets?: readonly string[];
    idempotent?: boolean | "required";
  },
>(config: R) {
  const { policy, capability, whenLocked = "closed", secrets = [], idempotent = false, ...route } = config;
  if (!OPERATION_ID.test(route.operationId)) {
    throw new Error(`the operationId ${route.operationId} of ${route.path} is not resource.operation in camelCase`);
  }
  const secretFields: ReadonlySet<string> = new Set(secrets);
  const operation: MiddlewareHandler<AppEnv> = async (c, next) => {
    c.set("operationId", route.operationId);
    c.set("secretFields", secretFields);
    await next();
  };
  const isCreate = createsResource(route);
  const isIdempotent = isCreate || idempotent !== false;
  const headers = idempotent === "required" ? RequiredIdempotencyHeaders : IdempotencyHeaders;
  if (isIdempotent && route.request?.headers) {
    throw new Error(`${route.operationId} creates a resource; its headers are the Idempotency-Key only`);
  }
  const gate: MiddlewareHandler<AppEnv>[] =
    capability && whenLocked === "closed"
      ? [
          async (c, next) => {
            await assertCapabilityEnabled(
              c.var.deps,
              capability,
              c.var.principal?.vendorId ?? c.var.session?.vendorId ?? null,
            );
            await next();
          },
        ]
      : [];
  return createRoute({
    ...route,
    ...(isIdempotent ? { request: { ...route.request, headers } } : {}),
    middleware: [
      operation,
      policy.middleware,
      ...gate,
      ...(idempotent === "required" ? [requireIdempotencyKey] : []),
      ...(isIdempotent ? [idempotency] : []),
    ],
    "x-auth-policy": policy.name,
    ...(capability ? { "x-capability": capability } : {}),
    ...(secrets.length > 0 ? { "x-secrets": [...secrets] } : {}),
    ...(AUTHZ_MATRIX[route.operationId]?.writes === "live" ? { "x-writes": "live" } : {}),
  });
}

export const Problem = problemSchema.openapi("Problem");

export const problemResponses = problemResponsesOf(Problem);

export { json };

export const body = <T extends z.ZodObject>(schema: T) => {
  if (schema.def.catchall?._zod.def.type !== "never") {
    throw new Error("a request body of the vendor API is a z.strictObject");
  }
  return { body: { content: { "application/json": { schema } }, required: true } };
};

export const instanceBody = <T extends z.ZodObject>(schema: T) => {
  if (schema.def.catchall !== undefined) {
    throw new Error("a request body of /v1/instance/* is a tolerant z.object that drops unknown keys");
  }
  return { body: { content: { "application/json": { schema } }, required: true } };
};

export const page = <T extends z.ZodType>(item: T) => pageSchema(item);

export const PAGE_LIMIT_CEILING = 1_000;

export const PageQuery = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_CEILING).optional(),
});

export const StatusResponse = z.object({ status: z.literal(true) }).openapi("Status");

export const ID_EXTENSION = "x-id";

export const idSchema = () =>
  z
    .string()
    .min(1)
    .max(64)
    .openapi({ [ID_EXTENSION]: true });

export const IdParam = z.object({ id: idSchema() });
