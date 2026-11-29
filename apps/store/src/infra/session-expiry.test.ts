import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "./testing.tsx";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { QueryClient } from "@tanstack/react-query";

const { meQuery } = await import("./queries.ts");
const { isStoreSessionLost, returnToSignInWhenSignedOut } = await import("./session-expiry.ts");

const ACCOUNT = { email: "ana@example.com" };
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function answerMe(status: number) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(status === 200 ? ACCOUNT : { code: "invalid_token" }), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

function routerAt(pathname: string) {
  const visits: string[] = [];
  return {
    visits,
    router: {
      state: { location: { pathname } },
      navigate: async ({ to }: { to: "/sign-in" }) => {
        visits.push(to);
      },
    },
  };
}

function clientWith(me: { email: string } | null) {
  const client = new QueryClient();
  client.setQueryData(meQuery.queryKey, me as never);
  return client;
}

test("a 401 invalid_token counts as a lost store session", () => {
  assert.equal(isStoreSessionLost(new ApiError(401, { code: "invalid_token" })), true);
  assert.equal(isStoreSessionLost(new ApiError(404, { code: "invalid_token" })), false);
  assert.equal(isStoreSessionLost(new ApiError(401, { code: "portal_forbidden" })), false);
});

test("a visitor who was signed in and lost the session goes to the sign-in", async () => {
  answerMe(401);
  const { router, visits } = routerAt("/orbit/buy");
  const client = clientWith(ACCOUNT);
  await returnToSignInWhenSignedOut(client, router);
  assert.deepEqual(visits, ["/sign-in"]);
  assert.equal(client.getQueryData(meQuery.queryKey), null);
});

test("a closed link seen by a visitor whose session still works stays on the page", async () => {
  answerMe(200);
  const { router, visits } = routerAt("/pay/mkpl_closed");
  await returnToSignInWhenSignedOut(clientWith(ACCOUNT), router);
  assert.deepEqual(visits, []);
});

test("an anonymous visitor on a closed link is not sent to the sign-in", async () => {
  answerMe(401);
  const { router, visits } = routerAt("/pay/mkpl_closed");
  await returnToSignInWhenSignedOut(clientWith(null), router);
  assert.deepEqual(visits, []);
});

test("the sign-in page itself never redirects", async () => {
  answerMe(401);
  const { router, visits } = routerAt("/sign-in");
  await returnToSignInWhenSignedOut(clientWith(ACCOUNT), router);
  assert.deepEqual(visits, []);
});
