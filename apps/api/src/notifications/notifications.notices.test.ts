import { expect, test } from "bun:test";
import { LOCALE_CODES } from "@marquekey/i18n";
import { NOTICES } from "@marquekey/platform/notices";
import { PERMISSIONS } from "@marquekey/platform/roles";
import { translate } from "../infra/i18n.ts";
import { type NoticeType, noticeEntry } from "./notifications.catalog.ts";
import { SAMPLES } from "./test/notifications.lab.ts";

function render(type: NoticeType, locale: (typeof LOCALE_CODES)[number], mode: "test" | "live" | null = "live") {
  const entry = noticeEntry(type);
  const sample = SAMPLES[type];
  if (!entry) {
    throw new Error(type);
  }
  return entry.render(
    {
      data: sample.data,
      severity: typeof entry.severity === "string" ? entry.severity : entry.severity[0],
      subject: sample.subject,
      mode,
      locale,
    },
    (message, values) => translate(locale, message, values),
  );
}

test("the catalog is the one of the spec: certificates, expiring licenses, usage limits, takeovers, webhooks, Stripe, payments and backups", () => {
  expect(Object.keys(NOTICES).sort()).toEqual([
    "activation.takeover",
    "backup.failed",
    "break_glass.opened",
    "certificate.expiring",
    "chat.integration_failed",
    "domain.certificate_failed",
    "domain.failed",
    "domain.verification_lost",
    "emission_report.missing",
    "host.verification_lost",
    "kms_key.failed",
    "license.document_rejected",
    "license.expiring",
    "license.limit_clamped",
    "order.mismatch",
    "payment.disputed",
    "payment.failed",
    "payment.refunded",
    "payment_link.expired",
    "payment_link.paid",
    "provider.event_mismatch",
    "provider.events_unmapped",
    "sales.contact_received",
    "siem.destination_failing",
    "stripe.connection_lost",
    "subscription.cancel_failed",
    "subscription.sync_failed",
    "support_access.requested",
    "trial.converted",
    "trial.ending",
    "trial.expired",
    "update.available",
    "update.checks_failing",
    "update.failed",
    "update.security_available",
    "update.succeeded",
    "usage.disputed",
    "usage.invoice_failed",
    "usage.invoice_unpaid",
    "usage.limit_reached",
    "usage.threshold_reached",
    "user.second_factor_disabled",
    "vendor.operator_action",
    "vendor.plan_edited",
    "vendor.plan_usage",
    "vendor.standing",
    "webhook.delivery_failed",
  ]);
});

test("every permission an audience names exists and every notice has a group, a description and channels", () => {
  for (const entry of Object.values(NOTICES)) {
    if (entry.audience.kind === "permission") {
      expect(Object.hasOwn(PERMISSIONS, entry.audience.permission)).toBe(true);
    }
    expect(entry.defaults.inApp || entry.defaults.email).toBe(true);
    expect(entry.description.message.length).toBeGreaterThan(5);
  }
});

test("takeovers and usage limits go to owners and admins, by bell and email", () => {
  for (const type of ["activation.takeover", "usage.limit_reached"] as const) {
    expect(NOTICES[type].audience).toEqual({ kind: "roles", roles: ["owner", "admin"] });
    expect(NOTICES[type].defaults).toEqual({ inApp: true, email: true });
  }
});

test("a backup failure is mandatory and goes to the operator", () => {
  expect(NOTICES["backup.failed"].mandatory).toBe(true);
  expect(NOTICES["backup.failed"].audience).toEqual({ kind: "operator" });
});

test("a second factor turned off and a break-glass opened are mandatory and reach the owners by bell and email", () => {
  for (const type of ["user.second_factor_disabled", "break_glass.opened"] as const) {
    expect(NOTICES[type].mandatory).toBe(true);
    expect(NOTICES[type].audience).toEqual({ kind: "roles", roles: ["owner"] });
    expect(NOTICES[type].defaults).toEqual({ inApp: true, email: true });
  }
  expect(render("user.second_factor_disabled", "en").text).toContain("ana@acme.test");
  const breakGlass = render("break_glass.opened", "en");
  expect(breakGlass.text).toContain("operator@acme.test");
  expect(breakGlass.text).toContain("read-only");
  expect(breakGlass.text).toContain("30 minutes");
});

test("texts render in every language without placeholders, raw enums or ISO dates", () => {
  for (const type of Object.keys(NOTICES) as NoticeType[]) {
    for (const locale of LOCALE_CODES) {
      const rendered = render(type, locale);
      const all = [rendered.title, rendered.text, ...rendered.fields.map((field) => field.value)].join(" ");
      expect(all).not.toMatch(/[{}]/);
      expect(all).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
      expect(all).not.toMatch(/authentication_failed|destination_unreachable/);
    }
  }
});

test("dates follow the language of the viewer", () => {
  const en = render("certificate.expiring", "en").text;
  const es = render("certificate.expiring", "es").text;
  const pt = render("certificate.expiring", "pt-BR").text;
  expect(en).toContain("November 9, 2026");
  expect(es).toContain("9 de noviembre de 2026");
  expect(pt).toContain("9 de novembro de 2026");
});

test("a takeover without a hostname reads right and the window comes from the data", () => {
  const entry = noticeEntry("activation.takeover");
  const base = {
    severity: "warning" as const,
    subject: SAMPLES["activation.takeover"].subject,
    mode: null,
    locale: "en",
  };
  const _ = (message: Parameters<typeof translate>[1], values?: Record<string, unknown>) =>
    translate("en", message, values);
  const withHost = entry?.render({ ...base, data: SAMPLES["activation.takeover"].data }, _);
  const withoutHost = entry?.render(
    { ...base, data: { ...SAMPLES["activation.takeover"].data, hostname: null, windowHours: 48 } },
    _,
  );
  expect(withHost?.text).toContain("(erp.globex.test)");
  expect(withoutHost?.text).not.toContain("(");
  expect(withoutHost?.text).toContain("48 hours");
});

test("the notice of a Contact sales request opens the screen of the requests", () => {
  expect(render("sales.contact_received", "en").path).toBe("/sales/contacts");
});
