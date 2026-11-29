import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./signup.page.tsx");
const queries = await import("./signup.queries.ts");

const options = { isAvailable: true, turnstileSiteKey: "site-key", credentialRules: { minLength: 12 } };

test("the sign-up form asks for the company, the person, the email and the password, and waits for Turnstile", () => {
  const html = render(Page, { seed: (client) => client.setQueryData(queries.signupOptionsQuery.queryKey, options) });
  for (const label of ["Company name", "Your name", "Work email", "Password"]) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /At least 12 characters/);
  assert.match(html, /autoComplete="new-password"|autocomplete="new-password"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>.*Create account/s);
});

test("without the Turnstile keys the page says sign-up is paused and shows no form", () => {
  const html = render(Page, {
    seed: (client) =>
      client.setQueryData(queries.signupOptionsQuery.queryKey, {
        ...options,
        isAvailable: false,
        turnstileSiteKey: null,
      }),
  });
  assert.match(html, /Sign-up is paused/);
  assert.doesNotMatch(html, /<form/);
});

test("the sign-up offers Google and GitHub when the instance has them", async () => {
  const session = await import("../infra/session.ts");
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(queries.signupOptionsQuery.queryKey, options);
      client.setQueryData(session.authOptionsQuery.queryKey, {
        passkeysEnabled: false,
        socialProviders: ["github", "google"],
        credentialRules: { minLength: 12 },
        turnstileSiteKey: null,
        isCloud: false,
      });
    },
  });
  assert.match(html, /Continue with GitHub/);
  assert.match(html, /Continue with Google/);
});

test("only a 404 of the sign-up options means closed; any other error is shown as an error", async () => {
  const { ApiError } = await import("@marquekey/ui/api-error.ts");
  const closed = render(Page, {
    seed: (client) => {
      client
        .getQueryCache()
        .build(client, { queryKey: queries.signupOptionsQuery.queryKey })
        .setState({
          status: "error",
          error: new ApiError(404, {}),
        });
    },
  });
  assert.match(closed, /Sign-up is closed/);
  const broken = render(Page, {
    seed: (client) => {
      client
        .getQueryCache()
        .build(client, { queryKey: queries.signupOptionsQuery.queryKey })
        .setState({
          status: "error",
          error: new ApiError(500, {}),
        });
    },
  });
  assert.doesNotMatch(broken, /Sign-up is closed/);
});
