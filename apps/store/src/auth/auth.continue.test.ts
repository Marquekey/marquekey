import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import "../infra/testing.tsx";
import { QueryClient } from "@tanstack/react-query";

const { continueAfterSignIn, continueAfterSocialSignIn, continueWhenSignedInElsewhere } = await import(
  "./auth.continue.ts"
);
const { meQuery } = await import("../infra/queries.ts");
const { rememberReturn } = await import("../infra/return-to.ts");

const ACCOUNT = {
  id: "scu_1",
  email: "ada@example.test",
  name: "Ada",
  locale: "en",
  contacts: [],
  needsProfile: false,
};
const originalFetch = globalThis.fetch;
let replaced: string[] = [];
let calls = 0;

beforeEach(() => {
  replaced = [];
  calls = 0;
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      setItem: (key: string, value: string) => saved.set(key, value),
      getItem: (key: string) => saved.get(key) ?? null,
      removeItem: (key: string) => saved.delete(key),
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis.window, "location", {
    value: {
      origin: "http://localhost",
      pathname: "/test/sign-in",
      search: "",
      hash: "",
      replace: (to: string) => replaced.push(to),
    },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function answerMe(account: object | null) {
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify(account ?? { code: "invalid_token" }), {
      status: account ? 200 : 401,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function signedOutClient() {
  const client = new QueryClient();
  client.setQueryData(meQuery.queryKey, null);
  return client;
}

test("a tab waiting on the sign-in continues to its pending page once another tab signed in", async () => {
  rememberReturn("/test/orbit/trial");
  answerMe(ACCOUNT);
  const client = signedOutClient();
  await continueWhenSignedInElsewhere(client);
  assert.deepEqual(replaced, ["/test/orbit/trial"]);
  assert.equal(client.getQueryData(meQuery.queryKey)?.email, ACCOUNT.email);
});

test("focus and visibility rechecks that land together continue only once", async () => {
  rememberReturn("/test/orbit/trial");
  answerMe(ACCOUNT);
  const client = signedOutClient();
  await Promise.all([continueWhenSignedInElsewhere(client), continueWhenSignedInElsewhere(client)]);
  assert.deepEqual(replaced, ["/test/orbit/trial"]);
});

test("an account without a profile goes to complete it and keeps the pending page", async () => {
  rememberReturn("/test/orbit/trial");
  answerMe({ ...ACCOUNT, needsProfile: true });
  await continueWhenSignedInElsewhere(signedOutClient());
  assert.deepEqual(replaced, ["/test/complete-account"]);
  assert.equal(sessionStorage.getItem("store.returnTo"), "/test/orbit/trial");
});

test("still signed out, the tab stays and keeps the pending page", async () => {
  rememberReturn("/test/orbit/trial");
  answerMe(null);
  await continueWhenSignedInElsewhere(signedOutClient());
  assert.deepEqual(replaced, []);
  assert.equal(sessionStorage.getItem("store.returnTo"), "/test/orbit/trial");
});

test("without a pending page in this tab nothing is asked and nothing moves", async () => {
  answerMe(ACCOUNT);
  await continueWhenSignedInElsewhere(signedOutClient());
  assert.equal(calls, 0);
  assert.deepEqual(replaced, []);
});

test("a stored return that leaves the store is never followed", async () => {
  answerMe(ACCOUNT);
  for (const path of ["//evil.test", "https://evil.test", "/\\evil.test", "javascript:alert(1)", "/\t/evil.test"]) {
    sessionStorage.setItem("store.returnTo", path);
    await continueWhenSignedInElsewhere(signedOutClient());
  }
  assert.deepEqual(replaced, []);
  assert.equal(calls, 0);
});

test("after the magic link an unsafe stored return falls back to the store home", () => {
  sessionStorage.setItem("store.returnTo", "//evil.test");
  continueAfterSignIn(ACCOUNT);
  assert.deepEqual(replaced, ["/test/"]);
});

test("back from a social sign-in an account without a profile completes it and keeps the pending page", async () => {
  rememberReturn("/test/orbit/buy?plan=starter");
  answerMe({ ...ACCOUNT, needsProfile: true });
  assert.equal(await continueAfterSocialSignIn(signedOutClient()), true);
  assert.deepEqual(replaced, ["/test/complete-account"]);
  assert.equal(sessionStorage.getItem("store.returnTo"), "/test/orbit/buy?plan=starter");
});

test("back from a social sign-in a complete account returns to the page where the sign-in started", async () => {
  rememberReturn("/test/orbit/buy?plan=starter");
  answerMe(ACCOUNT);
  const client = signedOutClient();
  assert.equal(await continueAfterSocialSignIn(client), true);
  assert.deepEqual(replaced, ["/test/orbit/buy?plan=starter"]);
  assert.equal(client.getQueryData(meQuery.queryKey)?.email, ACCOUNT.email);
});

test("back from a social sign-in an unsafe stored return falls back to the store home", async () => {
  sessionStorage.setItem("store.returnTo", "//evil.test");
  answerMe(ACCOUNT);
  assert.equal(await continueAfterSocialSignIn(signedOutClient()), true);
  assert.deepEqual(replaced, ["/test/"]);
});

test("back from a social sign-in without a session nothing moves", async () => {
  rememberReturn("/test/orbit/trial");
  answerMe(null);
  assert.equal(await continueAfterSocialSignIn(signedOutClient()), false);
  assert.deepEqual(replaced, []);
});
