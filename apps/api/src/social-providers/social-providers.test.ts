import { expect, test } from "bun:test";
import { socialProviders } from "@marquekey/db/social-providers";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("social-providers");
const harness = useHarness("social_providers");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};

test("the operator configures a provider with a write-only secret and the sign-in options show it", async () => {
  expect((await harness.request(null, "GET", "/v1/auth-options")).json).toMatchObject({
    socialProviders: [],
    isCloud: false,
  });
  const saved = await harness.request(operator, "PUT", "/v1/social-providers/github", {
    clientId: "client-1",
    clientSecret: "very-secret-value",
  });
  expect(saved.status).toBe(200);
  expect(saved.text).not.toContain("very-secret-value");
  const [row] = await harness.db.select().from(socialProviders);
  expect(row?.clientSecretEnc).not.toContain("very-secret-value");
  expect((await harness.request(null, "GET", "/v1/auth-options")).json).toMatchObject({ socialProviders: ["github"] });
  const keep = await harness.request(operator, "PUT", "/v1/social-providers/github", { clientId: "client-2" });
  expect(keep.json).toMatchObject({ clientId: "client-2", isConfigured: true });
  expect((await harness.request(operator, "DELETE", "/v1/social-providers/github")).status).toBe(200);
  expect((await harness.request(null, "GET", "/v1/auth-options")).json).toMatchObject({ socialProviders: [] });
});

test("a provider without a secret cannot be saved and only the operator manages providers", async () => {
  const missing = await harness.request(operator, "PUT", "/v1/social-providers/google", { clientId: "x" });
  expect(missing.status).toBe(400);
  const owner = harness.principal();
  expect((await harness.request(owner, "GET", "/v1/social-providers")).status).toBe(403);
});
