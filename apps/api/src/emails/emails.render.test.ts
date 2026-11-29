import { expect, test } from "bun:test";
import { LOCALE_CODES } from "@marquekey/i18n";
import { EMAIL_DEFAULTS, EMAIL_KEYS, variablesOf } from "@marquekey/i18n/emails";
import { AppError } from "../infra/errors.ts";
import { assertKnownVariables, type EmailBrand, NEUTRAL_COLORS, renderEmail, sampleValuesOf } from "./emails.render.ts";

const brand: EmailBrand = {
  name: "Acme",
  legalName: "Acme Inc.",
  supportEmail: "help@acme.test",
  supportUrl: null,
  termsUrl: "https://acme.test/terms",
  privacyUrl: null,
  hasLogo: false,
  poweredBy: false,
  radius: 8,
  colors: NEUTRAL_COLORS,
};

const base = { locale: "en" as const, brand, origin: null, isTest: false };

test("a variable outside the closed list of the email is refused with its name", () => {
  const refused = () => assertKnownVariables("magic_link", "Hi {{customer.name}}");
  expect(refused).toThrow(AppError);
  try {
    refused();
  } catch (error) {
    expect((error as AppError).code).toBe("template_variable_unknown");
    expect((error as AppError).extra).toEqual({ variable: "customer.name" });
  }
  expect(() => assertKnownVariables("magic_link", "{{ link.url }} {{brand.name}}")).not.toThrow();
  expect(() => assertKnownVariables("magic_link", "{{}}")).toThrow(AppError);
});

test("values are escaped and cannot add markup, formatting or an unsafe link", () => {
  const rendered = renderEmail({
    ...base,
    subject: "Hi {{customer.name}}\nBcc: x@evil.test",
    bodyMd: "Hello {{customer.name}}\n\n[open]({{portal.url}})\n\n[again]({{store.url}})",
    values: {
      "customer.name": '<img src=x onerror="alert(1)">**bold**',
      "portal.url": "javascript:alert(1)",
      "store.url": "https://shop.test/?a=1&b=2",
    },
  });
  expect(rendered.subject).not.toContain("\n");
  expect(rendered.html).not.toContain("<img src=x");
  expect(rendered.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;**bold**");
  expect(rendered.html).not.toContain("<strong>bold");
  expect(rendered.html).toContain('href="#"');
  expect(rendered.html).not.toContain("javascript:");
  expect(rendered.html).toContain('href="https://shop.test/?a=1&amp;b=2"');
  expect(rendered.text).toContain("again: https://shop.test/?a=1&b=2");
});

test("raw HTML written in the Markdown of a template is shown as text", () => {
  const rendered = renderEmail({
    ...base,
    subject: "s",
    bodyMd: '<script>alert(1)</script> [x](https://a.test" onclick="y)',
    values: {},
  });
  expect(rendered.html).not.toContain("<script>");
  expect(rendered.html).not.toContain('onclick="y');
});

test("the layout carries the brand and the test mode prefix", () => {
  const rendered = renderEmail({ ...base, isTest: true, subject: "Hello", bodyMd: "Body", values: {} });
  expect(rendered.subject).toBe("[Test] Hello");
  expect(rendered.html).toContain("Acme");
  expect(rendered.html).toContain("https://acme.test/terms");
  expect(rendered.text).toContain("(c) Acme Inc.");
});

test("every default of every language uses only its variables and none says Marquekey", () => {
  for (const locale of LOCALE_CODES) {
    for (const key of EMAIL_KEYS) {
      const { subject, body } = EMAIL_DEFAULTS[locale][key];
      expect(() => assertKnownVariables(key, subject, body)).not.toThrow();
      const rendered = renderEmail({ ...base, locale, subject, bodyMd: body, values: sampleValuesOf(key, brand) });
      expect(`${rendered.subject}${rendered.html}${rendered.text}`.toLowerCase()).not.toContain("marquekey");
      expect(rendered.text).not.toContain("{{");
    }
  }
  expect(variablesOf("license_key")).toContain("license.key");
});
