import { expect, test } from "bun:test";
import { DrizzleQueryError, sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import { useHarness } from "./infra/testing.ts";

const harness = useHarness("app");

test("a request that fails inside a query logs the failure without the parameters of the query", async () => {
  const lines: unknown[] = [];
  const app = createApp({ ...harness.deps, log: (event, data) => lines.push({ event, data }) }, []);
  app.get("/v1/explode", async (c) => {
    await c.var.deps.db.execute(
      sql`insert into vendors (id, name, slug) values (${"ven_SENTINEL0000000000000000A"}, ${"sentinel-secret"}, null)`,
    );
    return c.json({ ok: true });
  });
  const response = await app.request("/v1/explode");
  expect(response.status).toBe(500);
  const logged = JSON.stringify(lines);
  expect(logged).not.toContain("sentinel-secret");
  expect(logged).not.toContain("SENTINEL");
  expect(lines).toEqual([
    {
      event: "request.failed",
      data: expect.objectContaining({
        method: "GET",
        path: "/v1/explode",
        code: "23502",
        errorClass: expect.any(String),
      }),
    },
  ]);
  expect((lines[0] as { data: { requestId: string } }).data.requestId).toBe(response.headers.get("Request-Id") ?? "");
});

test("a request that loses the database answers 503 with Retry-After, and any other failure stays 500", async () => {
  const failures = {
    "/v1/closed": Object.assign(new Error("write CONNECTION_CLOSED"), { code: "CONNECTION_CLOSED" }),
    "/v1/no-primary": Object.assign(new Error("no host"), { code: "NO_WRITABLE_HOST" }),
    "/v1/refused": Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
    "/v1/shutdown": new DrizzleQueryError("select 1", [], Object.assign(new Error("shutdown"), { code: "57P01" })),
    "/v1/read-only": new DrizzleQueryError("insert", [], Object.assign(new Error("read only"), { code: "25006" })),
    "/v1/link": new DrizzleQueryError("select 1", [], Object.assign(new Error("link"), { code: "08006" })),
  };
  const app = createApp({ ...harness.deps, log: () => {} }, []);
  for (const [path, failure] of Object.entries(failures)) {
    app.get(path, () => {
      throw failure;
    });
  }
  app.get("/v1/other", () => {
    throw Object.assign(new Error("unique"), { code: "23505" });
  });
  for (const path of Object.keys(failures)) {
    const response = await app.request(path);
    expect(response.status, path).toBe(503);
    expect(response.headers.get("retry-after"), path).toBe("5");
    expect(await response.json()).toMatchObject({ code: "service_unavailable", retryAfter: 5 });
  }
  const other = await app.request("/v1/other");
  expect(other.status).toBe(500);
  expect(other.headers.get("retry-after")).toBeNull();
});

const MEDIA_ID = "01JZ0000000000000000000000";

test("a body with a Content-Type the operation does not declare answers 415 unsupported_media_type and logs no failure", async () => {
  const lines: string[] = [];
  const app = createApp({ ...harness.apiDeps, log: (event) => lines.push(event) });
  const owner = { vendorId: `ven_${MEDIA_ID}`, mode: "test", resellerId: null } as const;
  const cookie = await harness.credentialHeaders(owner);
  const cases = [
    { method: "POST", path: "/v1/cli-logins", type: "text/plain", auth: false },
    { method: "POST", path: `/v1/sso/saml/sso_${MEDIA_ID}/acs`, type: "application/json", auth: false },
    { method: "POST", path: "/v1/cli-logins", type: null, auth: false },
    { method: "PUT", path: `/v1/brands/brd_${MEDIA_ID}/assets/logo_light`, type: "image/png", auth: true },
    {
      method: "POST",
      path: `/v1/products/prd_${MEDIA_ID}/modes/test/root/import`,
      type: "application/octet-stream",
      auth: true,
    },
    { method: "POST", path: `/v1/licenses/lic_${MEDIA_ID}/offline-activations`, type: "text/plain", auth: true },
    { method: "POST", path: "/v1/cloud/imports", type: "application/json", auth: true },
  ] as const;
  for (const { method, path, type, auth } of cases) {
    const response = await app.request(`${harness.config.MARQUEKEY_PUBLIC_URL}${path}`, {
      method,
      headers: {
        ...(auth ? cookie : {}),
        ...(type ? { "content-type": type } : {}),
        "x-forwarded-for": "203.0.113.10",
      },
      body: "{}",
    });
    const body = (await response.json()) as { code: string };
    expect([path, type, response.status, body.code]).toEqual([path, type, 415, "unsupported_media_type"]);
  }
  expect(lines).not.toContain("request.failed");
});

test("the panel and the docs keep the email preview exceptions in their CSP, and the store, the portal and the API get the strict one", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} }, []);
  app.get("/dashboard/*", (c) => c.html("<div id=root></div>"));
  app.get("/docs/*", (c) => c.html("<div id=docs></div>"));
  app.get("/s/acme", (c) => c.html("<div id=store></div>"));
  app.get("/p/acme/licenses", (c) => c.html("<div id=portal></div>"));
  const csp = async (path: string) => (await app.request(path)).headers.get("content-security-policy") ?? "";
  for (const path of ["/dashboard/", "/dashboard/emails", "/docs/guides"]) {
    const policy = await csp(path);
    expect(policy, path).toContain("img-src 'self' https:;");
    expect(policy, path).toContain("style-src 'self'; style-src-attr 'unsafe-inline';");
    expect(policy, path).toContain("frame-ancestors 'none'");
    expect(policy, path).not.toContain("data:");
  }
  for (const path of ["/s/acme", "/p/acme/licenses", "/v1/missing", "/dashboards"]) {
    const policy = await csp(path);
    expect(policy, path).toContain("img-src 'self';");
    expect(policy, path).toContain("style-src 'self';");
    expect(policy, path).not.toContain("unsafe-inline");
    expect(policy, path).not.toContain("https:");
    expect(policy, path).not.toContain("data:");
    expect(policy, path).toContain("frame-ancestors 'none'");
  }
});

test("only the panel loads Turnstile, from exactly its origin, for the sign-up, the login and the password reset", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} }, []);
  app.get("/dashboard/*", (c) => c.html("<div id=root></div>"));
  app.get("/docs/*", (c) => c.html("<div id=docs></div>"));
  app.get("/s/acme", (c) => c.html("<div id=store></div>"));
  app.get("/p/acme/licenses", (c) => c.html("<div id=portal></div>"));
  const csp = async (path: string) => (await app.request(path)).headers.get("content-security-policy") ?? "";
  for (const path of [
    "/dashboard",
    "/dashboard/",
    "/dashboard/signup",
    "/dashboard/verify-email",
    "/dashboard/login",
  ]) {
    const policy = await csp(path);
    expect(policy, path).toContain("script-src 'self' https://challenges.cloudflare.com;");
    expect(policy, path).toContain("frame-src https://challenges.cloudflare.com;");
    expect(policy, path).toContain("default-src 'self';");
    expect(policy, path).not.toContain("unsafe-eval");
    expect(policy, path).not.toContain("*");
  }
  for (const path of ["/docs/guides", "/s/acme", "/p/acme/licenses", "/v1/missing", "/dashboards"]) {
    const policy = await csp(path);
    expect(policy, path).toContain("script-src 'self';");
    expect(policy, path).not.toContain("challenges.cloudflare.com");
    expect(policy, path).not.toContain("frame-src");
  }
});

test("the panel, the docs, the store, the portal and the API send the referrer only to their own origin, so a form posted by a page carries its Origin", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} }, []);
  app.get("/dashboard/*", (c) => c.html("<div id=root></div>"));
  app.get("/docs/*", (c) => c.html("<div id=docs></div>"));
  app.get("/s/acme", (c) => c.html("<div id=store></div>"));
  app.get("/p/acme/licenses", (c) => c.html("<div id=portal></div>"));
  for (const path of ["/dashboard/", "/docs/guides", "/s/acme", "/p/acme/licenses", "/v1/missing"]) {
    const response = await app.request(path);
    expect(response.headers.get("referrer-policy"), path).toBe("same-origin");
    expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
    expect(response.headers.get("x-frame-options"), path).toBe("SAMEORIGIN");
  }
});

test("the trial page of the store sends no referrer at all, so its #id never travels in a Referer (PQ 6.8)", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} }, []);
  const pages = ["/acme-cli/trial", "/test/acme-cli/trial", "/store/acme-cli/trial", "/s/acme/acme-cli/trial/"];
  for (const path of pages) {
    app.get(path, (c) => c.html("<div id=store></div>"));
  }
  for (const path of pages) {
    const response = await app.request(path);
    expect(response.headers.get("referrer-policy"), path).toBe("no-referrer");
  }
  for (const path of ["/acme-cli/buy", "/trial", "/v1/store/trials", "/acme-cli/trials"]) {
    const response = await app.request(path);
    expect(response.headers.get("referrer-policy"), path).toBe("same-origin");
  }
});

test("a path with an encoded line break still goes through the global middleware before the 404", async () => {
  const app = createApp({ ...harness.deps, log: () => {} }, []);
  app.get("/v1/things/:id", (c) => c.json({ id: c.req.param("id") }));
  for (const path of ["/v1/things%0A/a", "/x%0Ay", "/v1/things%0D%0A/a"]) {
    const response = await app.request(path);
    expect(response.status, path).toBe(404);
    expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
    expect(response.headers.get("request-id"), path).toBeTruthy();
  }
});
