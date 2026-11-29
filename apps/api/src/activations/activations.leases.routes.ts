import { leaseReleaseResponseSchema, leaseRequestSchema, leaseResponseSchema } from "@marquekey/contracts/instance";
import type { App } from "../infra/context.ts";
import { defineRoute, instanceBody, json, problemResponses } from "../infra/http.ts";
import { borrowLease, checkoutLease, releaseInstanceLease, renewLease } from "./activations.leases.instance.ts";
import { requireInstanceSignature } from "./activations.signature.ts";

const INSTANCE = ["instance"];

const LeaseInput = instanceBody(leaseRequestSchema.openapi("LeaseRequest", { example: { seconds: 86_400 } }));
const Leased = json(leaseResponseSchema.openapi("Lease"));

const checkout = defineRoute({
  method: "post",
  path: "/v1/instance/leases/checkout",
  operationId: "instance.leaseCheckout",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { ...LeaseInput },
  responses: { 200: Leased, ...problemResponses },
});

const renew = defineRoute({
  method: "post",
  path: "/v1/instance/leases/renew",
  operationId: "instance.leaseRenew",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { ...LeaseInput },
  responses: { 200: Leased, ...problemResponses },
});

const borrow = defineRoute({
  method: "post",
  path: "/v1/instance/leases/borrow",
  operationId: "instance.leaseBorrow",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { ...LeaseInput },
  responses: { 200: Leased, ...problemResponses },
});

const release = defineRoute({
  method: "post",
  path: "/v1/instance/leases/release",
  operationId: "instance.leaseRelease",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  responses: { 200: json(leaseReleaseResponseSchema.openapi("LeaseReleased")), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(checkout, async (c) => c.json(await checkoutLease(c.var.deps, c.var.signedInstance), 200));
  app.openapi(renew, async (c) => c.json(await renewLease(c.var.deps, c.var.signedInstance), 200));
  app.openapi(borrow, async (c) =>
    c.json(await borrowLease(c.var.deps, c.var.signedInstance, c.req.valid("json").seconds), 200),
  );
  app.openapi(release, async (c) => c.json(await releaseInstanceLease(c.var.deps, c.var.signedInstance), 200));
}
