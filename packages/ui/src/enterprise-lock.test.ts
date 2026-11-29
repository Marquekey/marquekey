/// <reference types="bun" />

import { mock } from "bun:test";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, ""),
  }),
}));

const { EnterpriseLock, enterpriseLockButtons, NO_LINKS } = await import("./enterprise-lock.tsx");

const LINKS = {
  contactSales: "mailto:sales@example.test",
  trial: null,
};

function render(props: Partial<Parameters<typeof EnterpriseLock>[0]>) {
  return renderToStaticMarkup(
    createElement(EnterpriseLock, {
      feature: "SCIM",
      audience: "add_license",
      links: LINKS,
      onOpenLicense: () => {},
      ...props,
    }),
  );
}

test("the owner of an instance without a license sees Go to license and Contact sales, and no trial without a link", () => {
  const html = render({});
  assert.match(html, /SCIM is an Enterprise feature/);
  assert.match(html, /Add a license to use it on this instance/);
  assert.match(html, /Go to license/);
  assert.match(html, /Contact sales/);
  assert.doesNotMatch(html, /Get a license/);
  assert.doesNotMatch(html, /Start free trial/);
});

test("the trial button appears only when the platform has a trial link", () => {
  const html = render({ links: { ...LINKS, trial: "/v1/platform/license/trial" } });
  assert.match(html, /<button[^>]*>Start free trial/);
  assert.doesNotMatch(html, /href="[^"]*trial/);
});

test("with an active license that lacks the feature, the owner only gets Contact sales", () => {
  const html = render({ audience: "missing_feature" });
  assert.match(html, /Your license doesn&#x27;t include it/);
  assert.match(html, /Contact sales/);
  assert.doesNotMatch(html, /Get a license|Add to license/);
  assert.doesNotMatch(render({ audience: "missing_feature", links: NO_LINKS }), /<a /);
});

test("with an expired license the owner is told the settings are saved and goes to the license", () => {
  const html = render({ audience: "expired" });
  assert.match(html, /Your license expired. Your settings are saved and come back with the license/);
  assert.match(html, /Go to license/);
  assert.doesNotMatch(html, /Get a license/);
});

test("a member of a self-hosted instance is told to ask the owner, without buttons", () => {
  const html = render({ audience: "ask_owner", links: NO_LINKS });
  assert.match(html, /Ask the owner of this instance to add it/);
  assert.doesNotMatch(html, /<a |<button/);
});

test("a tenant of a cloud platform sees it is not available and never the word license", () => {
  const html = render({ audience: "unavailable", links: NO_LINKS });
  assert.match(html, /Not available on this platform/);
  assert.doesNotMatch(html, /license/i);
  assert.doesNotMatch(html, /<a |<button/);
});

test("nobody who cannot buy gets a purchase button even if links are present", () => {
  for (const audience of ["ask_owner", "unavailable"] as const) {
    assert.deepEqual(enterpriseLockButtons(audience, LINKS), []);
  }
});

test("Manage what exists shows only when the screen offers it", () => {
  assert.doesNotMatch(render({}), /Manage what exists/);
  assert.match(render({ onManage: () => {} }), /Manage what exists/);
});
