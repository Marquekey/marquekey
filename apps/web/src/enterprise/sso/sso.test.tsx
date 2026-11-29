import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import type { CapabilityState } from "../../capabilities/capabilities.queries.ts";
import { infinite, render } from "../../infra/testing.tsx";

const { Page } = await import("./sso.page.tsx");
const { ssoConnectionsQuery, ssoErrorMessage, startSso } = await import("./sso.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
const { authPolicyQuery } = await import("../../users/users.queries.ts");

const CONNECTION = {
  id: "sso_1",
  name: "Entra staging",
  status: "draft",
  allowMissingEmailVerified: false,
  jitProvisioning: true,
  domains: [],
  isTested: false,
  lastTestPassedAt: null,
  identityChangedAt: null,
  firstActivatedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  protocol: "oidc",
  issuer: "https://login.example.com/v2.0",
  clientId: "client",
  scopes: ["openid"],
  emailClaim: "email",
  nameClaim: "name",
  redirectUrl: "https://marquekey.example.com/v1/auth/sso/oidc/callback/sso_1",
};

function seed(client: QueryClient, status: CapabilityState["status"]) {
  client.setQueryData(capabilitiesQuery.queryKey, {
    state: status === "locked" ? "unlicensed" : "valid",
    upgradeUrl: null,
    items: [
      { capability: "auth.sso", tier: "enterprise", scope: "vendor", status, limitKey: "sso.users", limit: null },
    ],
  } as never);
  client.setQueryData(ssoConnectionsQuery.queryKey, infinite([CONNECTION]) as never);
  client.setQueryData(authPolicyQuery.queryKey, {
    sessionMaxAgeHours: null,
    sessionIdleMinutes: null,
    ssoRequired: false,
    instance: { sessionMaxAgeHours: 720, sessionIdleMinutes: 60 },
  });
}

test("a draft connection shows how far its setup went, and the page offers a new connection", () => {
  const html = render(Page, { seed: (client) => seed(client, "enabled") });
  assert.match(html, /Entra staging/);
  assert.match(html, /Saved/);
  assert.match(html, /Tested/);
  assert.match(html, /New connection/);
});

test("without the license the connections stay visible, read only, and nothing new can be created", () => {
  const html = render(Page, { seed: (client) => seed(client, "locked") });
  assert.match(html, /Entra staging/);
  assert.doesNotMatch(html, /New connection/);
  assert.match(html, /Not enforced while SSO is not in the license/);
});

test("an unknown SSO error code still tells the person to start again", () => {
  assert.deepEqual(ssoErrorMessage("whatever"), ssoErrorMessage(undefined));
  assert.notDeepEqual(ssoErrorMessage("sso_invalid_request"), ssoErrorMessage(undefined));
});

async function withFetch(answer: Response, run: () => Promise<void>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const assigned: string[] = [];
  const originalFetch = globalThis.fetch;
  const location = (globalThis as unknown as { window: { location: Record<string, unknown> } }).window.location;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer;
  }) as never;
  location.assign = (href: string) => assigned.push(href);
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    delete location.assign;
  }
  return { calls, assigned };
}

test("starting SSO is a same-origin JSON fetch whose answer the browser navigates to", async () => {
  const url = "https://login.example.com/authorize?state=ssi_1.x";
  const { calls, assigned } = await withFetch(
    new Response(JSON.stringify({ url }), { headers: { "content-type": "application/json" } }),
    () => startSso("sso_1", "test", "/dashboard/organization/sso"),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "/v1/auth/sso/start");
  assert.equal(calls[0]?.init.method, "POST");
  assert.equal(calls[0]?.init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), {
    connectionId: "sso_1",
    purpose: "test",
    returnPath: "/dashboard/organization/sso",
  });
  assert.deepEqual(assigned, [url]);
});

test("a refused SSO start rejects with the code of the server and does not navigate", async () => {
  const caught: unknown[] = [];
  const { assigned } = await withFetch(
    new Response(JSON.stringify({ code: "invalid_origin", message: "the request did not come from the dashboard" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    }),
    () =>
      startSso("sso_1", "login", "/dashboard").catch((error: unknown) => {
        caught.push(error);
      }),
  );
  assert.equal((caught[0] as { code?: string }).code, "invalid_origin");
  assert.deepEqual(assigned, []);
});
