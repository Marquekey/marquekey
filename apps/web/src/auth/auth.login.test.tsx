import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./auth.login.page.tsx");
const session = await import("../infra/session.ts");

const options = { passkeysEnabled: false, socialProviders: [], credentialRules: { minLength: 12 }, isCloud: false };

function signInButton(turnstileSiteKey: string | null) {
  const html = render(Page, {
    seed: (client) => client.setQueryData(session.authOptionsQuery.queryKey, { ...options, turnstileSiteKey }),
  });
  return /<button[^>]*>(?:(?!<button).)*Sign in<\/button>/s.exec(html)?.[0] ?? "";
}

test("with Turnstile set up, sign-in waits for the check", () => {
  assert.match(signInButton("site-key"), /disabled=""/);
});

test("without Turnstile, sign-in does not wait for a check", () => {
  assert.doesNotMatch(signInButton(null), /disabled=""/);
});
