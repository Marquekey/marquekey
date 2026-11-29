import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { getSignupOptions, resendVerification, signUp, verifySignup } from "./cloud-signup.service.ts";

const PendingSignup = z.object({ email: z.string() }).openapi("CloudSignupPending");

const options = defineRoute({
  method: "get",
  path: "/v1/cloud/signup",
  operationId: "cloudSignup.get",
  policy: PUBLIC,
  responses: {
    200: json(
      z
        .object({
          isAvailable: z.boolean(),
          turnstileSiteKey: z.string().nullable(),
          credentialRules: z.object({ minLength: z.number().int() }),
        })
        .openapi("CloudSignupOptions"),
    ),
    ...problemResponses,
  },
});

const create = defineRoute({
  method: "post",
  path: "/v1/cloud/signup",
  operationId: "cloudSignup.create",
  policy: PUBLIC,
  secrets: ["password", "turnstileToken"],
  request: body(
    z
      .strictObject({
        email: z.string().min(3).max(320),
        password: z.string().min(1).max(128),
        name: z.string().trim().min(1).max(100),
        vendorName: z.string().trim().min(1).max(100),
        locale: z.string().max(10).optional(),
        turnstileToken: z.string().min(1).max(2048),
      })
      .openapi("CloudSignupInput", {
        example: {
          email: "owner@marquekey.com",
          password: "correct horse battery",
          name: "Owner",
          vendorName: "Example Inc",
          turnstileToken: "turnstile-response",
        },
      }),
  ),
  responses: { 202: json(PendingSignup), ...problemResponses },
});

const resend = defineRoute({
  method: "post",
  path: "/v1/cloud/signup/resend",
  operationId: "cloudSignup.resend",
  policy: PUBLIC,
  secrets: ["turnstileToken"],
  request: body(
    z
      .strictObject({ email: z.string().min(3).max(320), turnstileToken: z.string().min(1).max(2048) })
      .openapi("CloudSignupResendInput", {
        example: { email: "owner@marquekey.com", turnstileToken: "turnstile-response" },
      }),
  ),
  responses: { 202: json(PendingSignup), ...problemResponses },
});

const verify = defineRoute({
  method: "post",
  path: "/v1/cloud/signup/verify",
  operationId: "cloudSignup.verify",
  policy: PUBLIC,
  secrets: ["token", "password"],
  request: body(
    z
      .strictObject({ token: z.string().min(1).max(128), password: z.string().min(1).max(128) })
      .openapi("CloudSignupVerifyInput", {
        example: { token: "mk_vfy_example", password: "correct horse battery" },
      }),
  ),
  responses: {
    200: json(
      z
        .object({
          email: z.string(),
          vendor: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
          productId: z.string(),
        })
        .openapi("CloudSignupVerified"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(options, async (c) => c.json(await getSignupOptions(c.var.deps), 200));
  app.openapi(create, async (c) => c.json(await signUp(c.var.deps, c.req.valid("json"), c.var.clientIp), 202));
  app.openapi(resend, async (c) =>
    c.json(await resendVerification(c.var.deps, c.req.valid("json"), c.var.clientIp), 202),
  );
  app.openapi(verify, async (c) => c.json(await verifySignup(c.var.deps, c.req.valid("json"), c.var.clientIp), 200));
}
