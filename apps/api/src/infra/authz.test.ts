import { expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { currentPrincipal, requireCredential } from "./authz.ts";
import type { App } from "./context.ts";
import { defineRoute, json, problemResponses } from "./http.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";

const random = seededRandom("authz");
const vendorId = fixtureId(random, "ven_");
const harness = useHarness("authz");

const whoAmI = defineRoute({
  method: "get",
  path: "/v1/whoami",
  operationId: "whoami.get",
  policy: requireCredential,
  responses: {
    200: json(
      z.object({ vendorId: z.string(), mode: z.string(), credentialKind: z.string(), role: z.string().nullable() }),
    ),
    ...problemResponses,
  },
});

const probe = {
  file: "whoami/whoami.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(whoAmI, (c) => {
      const { vendorId: id, mode, credentialKind, role } = currentPrincipal(c);
      return c.json({ vendorId: id, mode, credentialKind, role }, 200);
    });
  },
};

const client = () =>
  harness.withRoutes([...ROUTE_MODULES, probe], {
    ...AUTHZ_MATRIX,
    "whoami.get": { permission: "events:read", scope: "events:read" },
  });

const as = (extra: Partial<TestPrincipal>): TestPrincipal => ({ vendorId, mode: "test", resellerId: null, ...extra });

test("the vendor and the mode come from the credential and the context carries its kind", async () => {
  expect((await client().request(as({}), "GET", "/v1/whoami")).json).toEqual({
    vendorId,
    mode: "test",
    credentialKind: "cookie",
    role: "owner",
  });
  expect((await client().request(as({ mode: "live" }), "GET", "/v1/whoami")).json).toMatchObject({ mode: "live" });
  expect((await client().request(as({ credential: "cli" }), "GET", "/v1/whoami")).json).toMatchObject({
    credentialKind: "cli",
  });
  expect((await client().request(as({ mode: "live", credential: "api_key" }), "GET", "/v1/whoami")).json).toMatchObject(
    { credentialKind: "api_key", mode: "live" },
  );
});

test("a CLI session is trimmed to its mode_max: live with mode_max test is forbidden", async () => {
  const trimmed = await client().request(as({ mode: "live", credential: "cli", modeMax: "test" }), "GET", "/v1/whoami");
  expect(trimmed.status).toBe(403);
  const allowed = await client().request(as({ mode: "live", credential: "cli", modeMax: "live" }), "GET", "/v1/whoami");
  expect(allowed.status).toBe(200);
});

test("a session without the mode header works in test and a header that is not a mode is rejected", async () => {
  const headers = await harness.credentialHeaders(as({}));
  const { "marquekey-mode": _, ...withoutMode } = headers;
  const app = client().app;
  expect(await (await app.request("/v1/whoami", { headers: withoutMode })).json()).toMatchObject({ mode: "test" });
  const invalid = await app.request("/v1/whoami", { headers: { ...withoutMode, "marquekey-mode": "staging" } });
  expect(invalid.status).toBe(400);
});

test("a role none member and a stranger to the vendor are rejected", async () => {
  expect((await client().request(as({ role: "none" }), "GET", "/v1/whoami")).status).toBe(403);
  const stranger = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "owner" });
  const response = await client().request(as({ userId: stranger.userId }), "GET", "/v1/whoami");
  expect(response.status).toBe(403);
});

test("a 403 forbidden names the permission the role lacks, or the scope the API key lacks", async () => {
  const byRole = await harness.request(as({ role: "viewer" }), "GET", "/v1/domains");
  expect(byRole.status).toBe(403);
  expect(byRole.json).toMatchObject({ code: "forbidden", permission: "domains:manage" });
  const byScope = await harness.request(as({ credential: "api_key", scopes: ["events:read"] }), "GET", "/v1/licenses");
  expect(byScope.status).toBe(403);
  expect(byScope.json).toMatchObject({ code: "forbidden", scope: "licenses:read" });
  expect(byScope.json).not.toHaveProperty("permission");
});
