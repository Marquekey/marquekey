import { expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { problemSchema } from "@marquekey/contracts/problem";
import { defineMessage } from "@marquekey/i18n";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { requireCredential } from "./authz.ts";
import type { App } from "./context.ts";
import { AppError } from "./errors.ts";
import { body, defineRoute, instanceBody, json, problemBody, problemResponses, settingOfIssues } from "./http.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";

const vendor: TestPrincipal = { vendorId: "ven_01JA0000000000000000000000", mode: "test", resellerId: null };

const createExample = defineRoute({
  method: "post",
  path: "/v1/examples",
  operationId: "examples.create",
  policy: requireCredential,
  request: body(z.strictObject({ name: z.string().min(1), slug: z.string().min(1) }).openapi("ProductCreate")),
  responses: { 201: json(z.object({ vendorId: z.string(), name: z.string(), slug: z.string() })), ...problemResponses },
});

const exampleRoutes = {
  file: "examples/examples.routes.ts",
  registerRoutes: (app: App) => {
    app.openapi(createExample, (c) => c.json({ vendorId: c.var.principal.vendorId, ...c.req.valid("json") }, 201));
  },
};

const harness = useHarness("http", [...ROUTE_MODULES, exampleRoutes]);
const client = () =>
  harness.withRoutes([...ROUTE_MODULES, exampleRoutes], {
    ...AUTHZ_MATRIX,
    "examples.create": { permission: "products:manage" },
  });

test("POST /v1/examples with an unknown field answers 400", async () => {
  const response = await client().request(vendor, "POST", "/v1/examples", { name: "Acme", slug: "acme", extra: 1 });
  expect(response.status).toBe(400);
  expect(response.json).toMatchObject({ code: "invalid_request" });
});

test("POST /v1/examples with an invalid field names that field in setting", async () => {
  const response = await client().request(vendor, "POST", "/v1/examples", { name: "Acme", slug: "" });
  expect(response.status).toBe(400);
  expect(response.json).toMatchObject({ code: "invalid_request", setting: "slug" });
});

test("POST /v1/examples with two invalid fields leaves setting out", async () => {
  const response = await client().request(vendor, "POST", "/v1/examples", { name: "", slug: "" });
  expect(response.json).toMatchObject({ code: "invalid_request" });
  expect(response.json).not.toHaveProperty("setting");
});

test("POST /v1/examples with an unknown field leaves setting out", async () => {
  const response = await client().request(vendor, "POST", "/v1/examples", { name: "Acme", slug: "", extra: 1 });
  expect(response.json).not.toHaveProperty("setting");
});

test("the setting of the issues of a nested field is its whole path", () => {
  expect(settingOfIssues("json", [{ path: ["config", "bucket"] }, { path: ["config", "bucket"] }])).toBe(
    "config.bucket",
  );
});

test("the setting of the issues of an item of a list carries its index", () => {
  expect(settingOfIssues("json", [{ path: ["intervals", 0, "discountPercent"] }])).toBe("intervals.0.discountPercent");
});

test("the issues of two fields of one object have no setting", () => {
  expect(settingOfIssues("json", [{ path: ["config", "bucket"] }, { path: ["config", "region"] }])).toBeUndefined();
});

test("an issue without a path leaves the setting out", () => {
  expect(settingOfIssues("json", [{ path: ["slug"] }, { path: [] }])).toBeUndefined();
});

test("the issues of a form body name their field", () => {
  expect(settingOfIssues("form", [{ path: ["file"] }])).toBe("file");
});

test("the issues of the query have no setting", () => {
  expect(settingOfIssues("query", [{ path: ["limit"] }])).toBeUndefined();
});

test("the issues of the path params have no setting", () => {
  expect(settingOfIssues("param", [{ path: ["id"] }])).toBeUndefined();
});

test("the issues of the headers have no setting", () => {
  expect(settingOfIssues("header", [{ path: ["marquekey-mode"] }])).toBeUndefined();
});

test("a message that starts with a field name carries no setting by itself", () => {
  const named = problemBody(
    new AppError("invalid_request", defineMessage("returnUrl: the return address must use https")),
    "en",
  );
  expect(named).not.toHaveProperty("setting");
});

test("the setting of an error reaches the problem as it is", () => {
  const explicit = problemBody(
    new AppError("invalid_request", defineMessage("host: nope"), {}, { setting: "config.host" }),
    "en",
  );
  expect(explicit).toMatchObject({ setting: "config.host" });
});

test("POST /v1/examples with only known fields creates the product for the vendor of the credential", async () => {
  const response = await client().request(vendor, "POST", "/v1/examples", { name: "Acme", slug: "acme" });
  expect(response.status).toBe(201);
  expect(response.json).toEqual({ vendorId: vendor.vendorId, name: "Acme", slug: "acme" });
});

test("a route that requires a credential answers 401 without one", async () => {
  const response = await harness.request(null, "POST", "/v1/examples", { name: "Acme", slug: "acme" });
  expect(response.status).toBe(401);
});

test("a request body that is not strict is rejected when the route is defined", () => {
  expect(() => body(z.object({ name: z.string() }))).toThrow("a request body of the vendor API is a z.strictObject");
  expect(() => body(z.looseObject({ name: z.string() }))).toThrow(
    "a request body of the vendor API is a z.strictObject",
  );
});

test("a route declares its policy in the OpenAPI document", () => {
  const doc = harness.app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "http", version: "0" } });
  expect(doc.paths?.["/v1/examples"]?.post?.["x-auth-policy"]).toBe(requireCredential.name);
});

test("a request body of /v1/instance/* is tolerant and a strict one is rejected there", () => {
  expect(instanceBody(z.object({ nonce: z.string() })).body.required).toBe(true);
  expect(() => instanceBody(z.strictObject({ nonce: z.string() }))).toThrow(
    "a request body of /v1/instance/* is a tolerant z.object that drops unknown keys",
  );
});

test("a capability is emitted as x-capability and never reaches the route as a stray key", () => {
  const route = defineRoute({
    method: "get",
    path: "/v1/gated",
    operationId: "gated.get",
    policy: requireCredential,
    capability: "example.capability" as never,
    responses: { 200: json(z.object({})) },
  });
  expect((route as Record<string, unknown>)["x-capability"]).toBe("example.capability");
  expect("capability" in route).toBe(false);
  expect("policy" in route).toBe(false);
});

test("an error answers the problem contract with its doc URL and next step, in the language of the request", async () => {
  const english = await harness.request(null, "POST", "/v1/examples", { name: "Acme", slug: "acme" });
  expect(english.headers.get("content-type")).toBe("application/problem+json");
  const problem = problemSchema.parse(english.json);
  expect(problem).toMatchObject({
    code: "unauthenticated",
    docUrl: "https://docs.marquekey.com/errors/unauthenticated",
  });
  expect(problem.nextStep.length).toBeGreaterThan(0);
  expect(Object.keys(english.json as object)).not.toContain("detail");
  const missing = await harness.request(null, "GET", "/v1/nothing-here", undefined, {
    headers: { "accept-language": "es" },
  });
  expect(problemSchema.parse(missing.json).code).toBe("not_found");
  expect(missing.headers.get("content-language")).toBe("es");
});

test("/v1/openapi.json marks id completions and the list that feeds them", async () => {
  const response = await harness.request(vendor, "GET", "/v1/openapi.json");
  expect(response.status).toBe(200);
  const doc = response.json as {
    paths: Record<
      string,
      Record<string, { parameters?: { name: string; "x-completion"?: unknown }[] } & Record<string, unknown>>
    >;
  };
  const revoke = doc.paths["/v1/api-keys/{id}"]?.delete;
  expect(revoke?.parameters?.find((parameter) => parameter.name === "id")?.["x-completion"]).toBe("apiKeys");
  expect(doc.paths["/v1/api-keys"]?.get?.["x-completion-source"]).toMatchObject({ resource: "apiKeys", label: "name" });
});
