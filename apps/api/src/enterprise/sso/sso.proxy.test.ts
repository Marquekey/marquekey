import { beforeEach, expect, test } from "bun:test";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { useHarness } from "../../infra/testing.ts";
import { createSsoLab, createSsoWorld } from "./test/sso.test-lab.ts";

const PUBLIC_URL = "https://panel.proxy.test";

const harness = useHarness("sso_proxy", ROUTE_MODULES, { publicUrl: PUBLIC_URL });
let world: ReturnType<typeof createSsoWorld>;

beforeEach(async () => {
  world ??= createSsoWorld(harness);
  await world.resetRateLimits();
});

const SAME_ORIGIN_FETCH = {
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "sec-fetch-dest": "empty",
};

test("behind a proxy that ends TLS, the fetch of the dashboard starts SSO with the URL of the identity provider, signed in or not", async () => {
  const lab = await createSsoLab(harness, world, { slug: "proxy" });
  const { client, connection } = await lab.activeConnection();
  const body = { connectionId: connection.id, purpose: "login", returnPath: "/dashboard/products" };

  const fresh = await world.browser().request<{ url: string }>("POST", "/v1/auth/sso/start", {
    body,
    headers: { ...SAME_ORIGIN_FETCH, origin: PUBLIC_URL },
  });
  expect(fresh.status, fresh.text).toBe(200);
  expect(new URL(fresh.body.url).origin).toBe(lab.idp.issuer);
  expect(fresh.headers.getSetCookie().some((header) => header.startsWith("__Host-marquekey.sso="))).toBe(true);

  const signedIn = await client.request<{ url: string }>("POST", "/v1/auth/sso/start", {
    body: { ...body, purpose: "test" },
    headers: { ...SAME_ORIGIN_FETCH, origin: PUBLIC_URL },
  });
  expect(signedIn.status, signedIn.text).toBe(200);
  expect(new URL(signedIn.body.url).origin).toBe(lab.idp.issuer);
});

test("behind a proxy that ends TLS, a start without a usable Origin answers 403 invalid_origin", async () => {
  const lab = await createSsoLab(harness, world, { slug: "proxy-null" });
  const { client, connection } = await lab.activeConnection();
  const body = { connectionId: connection.id, purpose: "test" };
  for (const origin of ["null", "https://evil.example"]) {
    const answer = await client.request<{ code?: string }>("POST", "/v1/auth/sso/start", {
      body,
      headers: { ...SAME_ORIGIN_FETCH, origin },
    });
    expect(answer.status, origin).toBe(403);
    expect(answer.body.code, origin).toBe("invalid_origin");
  }
});
