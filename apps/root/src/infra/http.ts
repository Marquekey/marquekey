import { createRoute, type RouteConfig, z } from "@hono/zod-openapi";
import { requestLocale, translate } from "@marquekey/i18n/server";
import { ERRORS } from "@marquekey/platform/errors";
import { json, problemResponsesOf } from "@marquekey/platform/openapi";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type Policy, policyMiddleware } from "./auth.ts";
import type { AppEnv } from "./context.ts";
import type { AppError } from "./errors.ts";

export function problem(c: Context, error: AppError) {
  const status = ERRORS[error.code].status as ContentfulStatusCode;
  const detail = translate(requestLocale(c.req.header("accept-language")), error.detail, error.values);
  const body = { type: "about:blank", title: error.code, status, code: error.code, detail };
  return c.body(JSON.stringify(body), status, { "content-type": "application/problem+json" });
}

export function defineRoute<P extends string, R extends Omit<RouteConfig, "middleware" | "path"> & { path: P }>(
  policy: Policy,
  config: R,
) {
  return createRoute({
    ...config,
    middleware: [policyMiddleware(policy)],
  } as R & { middleware: MiddlewareHandler<AppEnv>[] });
}

const Problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  code: z.string(),
  detail: z.string(),
});

export const problemResponses = problemResponsesOf(Problem);

export { json };

export const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { "application/json": { schema } }, required: true },
});
