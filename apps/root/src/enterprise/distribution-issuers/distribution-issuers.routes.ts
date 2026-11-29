import { z } from "@hono/zod-openapi";
import { SETTINGS as DISTRIBUTION_SETTINGS } from "@marquekey/platform/distribution/distribution.settings";
import { SETTINGS as TRUST_SETTINGS } from "@marquekey/platform/trust/trust.settings";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../../infra/http.ts";
import { createDistributionIssuer, listDistributionIssuers, signBrandRequest } from "./distribution-issuers.service.ts";

const DistributionIssuer = z.object({
  kid: z.string(),
  rootKid: z.string(),
  productId: z.string(),
  mode: z.enum(["test", "live"]),
  certificate: z.string(),
  exp: z.string(),
  createdAt: z.string(),
  isActive: z.boolean(),
  isRevoked: z.boolean(),
});

const IssuerInput = z.strictObject({
  rootKid: z.string().min(1).max(128),
  days: DISTRIBUTION_SETTINGS["distribution.certificateDays"].schema,
  graceDays: TRUST_SETTINGS["issuer.certificateGraceDays"].schema,
});

const BrandRequest = z.strictObject({
  kid: z.string().min(1).max(128),
  product: z.string().min(1).max(128),
  mode: z.enum(["test", "live"]),
  sub: z.string().min(1).max(128),
  ver: z.number().int().positive(),
  brand: z.record(z.string(), z.unknown()),
  assets: z.array(z.strictObject({ kind: z.string(), path: z.string(), sha256: z.string() })).max(16),
  exp: z.number().int().positive(),
});

const list = defineRoute(
  { user: true },
  {
    method: "get",
    path: "/v1/distribution-issuers",
    responses: { 200: json(z.array(DistributionIssuer)), ...problemResponses },
  },
);

const create = defineRoute(
  { user: true },
  {
    method: "post",
    path: "/v1/distribution-issuers",
    request: body(IssuerInput),
    responses: { 201: json(DistributionIssuer), ...problemResponses },
  },
);

const sign = defineRoute(
  { user: true },
  {
    method: "post",
    path: "/v1/distribution-issuers/sign",
    request: body(z.strictObject({ request: BrandRequest })),
    responses: { 200: json(z.object({ token: z.string() })), ...problemResponses },
  },
);

export function registerDistributionIssuers(app: App) {
  app.openapi(list, async (c) => c.json(await listDistributionIssuers(c.var.deps), 200));
  app.openapi(create, async (c) =>
    c.json(await createDistributionIssuer(c.var.deps, c.var.user, c.req.valid("json")), 201),
  );
  app.openapi(sign, async (c) =>
    c.json(await signBrandRequest(c.var.deps, c.var.user, c.req.valid("json").request), 200),
  );
}
