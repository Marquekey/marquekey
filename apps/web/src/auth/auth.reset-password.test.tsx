import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./auth.reset-password.page.tsx");

test("without the token the page says why it cannot save and links to Forgot your password", () => {
  const html = render(Page);
  assert.match(html, /role="alert"[^>]*>.*link from the password reset email/s);
  assert.match(html, /href="\/forgot-password"/);
  assert.match(html, /disabled=""/);
});

test("the new password field does not cut a longer password; the page refuses it at the field instead", () => {
  assert.doesNotMatch(render(Page), /maxLength=/);
});
