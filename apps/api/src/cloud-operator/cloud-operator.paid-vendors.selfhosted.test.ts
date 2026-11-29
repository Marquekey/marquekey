import { expect, test } from "bun:test";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";

const harness = useHarness("paid_selfhosted");

test("outside the cloud profile the count does not exist", async () => {
  await seedProfile(harness.deps, "selfhosted");
  const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, harness.deps);
  const operator = {
    vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
    mode: "test" as const,
    resellerId: null,
    role: "owner" as const,
    isOperator: true,
  };
  const response = await client.request(operator, "GET", "/v1/cloud/operator/paid-vendors");
  expect(response.status).toBe(404);
});
