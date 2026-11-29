import { emailOutbox } from "@marquekey/db/emails";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import type { NoticeEventInput } from "../notifications.service.ts";
import { emitNotice } from "../notifications.service.ts";

const random = seededRandom("notifications-lab");

export const SAMPLES = {
  "usage.limit_reached": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", limitKey: "seats", limitName: "Seats", limit: 3, observed: 4 },
  },
  "usage.disputed": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", periodId: "upd_1", meterKey: "seats", message: "We never ran that many servers" },
  },
  "usage.invoice_failed": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: {
      licenseId: "lic_1",
      periodId: "upd_1",
      meterKey: "seats",
      reason: "stripe_error",
      message: "Stripe is unavailable",
    },
  },
  "usage.invoice_unpaid": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", periodId: "upd_1", invoiceId: "in_1", problem: "payment_failed" },
  },
  "usage.threshold_reached": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: {
      licenseId: "lic_1",
      ruleId: "uar_1",
      target: "meter",
      key: "seats",
      thresholdPercent: 80,
      percent: 85,
      used: 17,
      allowed: 20,
    },
  },
  "vendor.plan_usage": {
    subject: { type: "vendor", ref: "ven_1", name: "Acme" },
    data: { percent: 100, activeLicenses: 500, limit: 500, graceEndsAt: "2026-12-02T00:00:00.000Z" },
  },
  "vendor.plan_edited": {
    subject: { type: "vendor", ref: "ven_1", name: "Acme" },
    data: { planName: "Starter", effectiveFrom: "2026-12-02T00:00:00.000Z" },
  },
  "vendor.standing": {
    subject: { type: "vendor", ref: "ven_1", name: "Acme" },
    data: { state: "read_only", readOnlyAt: "2026-12-02T00:00:00.000Z", cancelAt: "2026-12-09T00:00:00.000Z" },
  },
  "support_access.requested": {
    subject: { type: "vendor", ref: "ven_1", name: "Acme" },
    data: { grantId: "sag_1", reason: "Customer reported failing activations", durationHours: 4 },
  },
  "vendor.operator_action": {
    subject: { type: "vendor", ref: "ven_1", name: "Acme" },
    data: { action: "plan_assigned" },
  },
  "user.second_factor_disabled": {
    subject: { type: "user", ref: "usr_1", name: "ana@acme.test" },
    data: { method: "totp" },
  },
  "break_glass.opened": {
    subject: { type: "user", ref: "usr_2", name: "operator@acme.test" },
    data: { grantId: "bgl_1", level: "read", reason: "Support ticket 4521: the owner cannot sign in", minutes: 30 },
  },
  "license.expiring": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: {
      licenseId: "lic_1",
      productName: "Acme Server",
      planName: "Pro",
      daysLeft: 7,
      endsAt: "2026-11-09T00:00:00.000Z",
    },
  },
  "activation.takeover": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", activationId: "act_1", hostname: "erp.globex.test", takeovers: 2, windowHours: 24 },
  },
  "host.verification_lost": {
    subject: { type: "product", ref: "prod_1", name: "Acme Server" },
    data: { hostId: "host_1", host: "licenses.acme.test", aliasUntil: "2026-11-09T00:00:00.000Z" },
  },
  "domain.verification_lost": {
    subject: { type: "brand_domain", ref: "bdom_1", name: "store.acme.test" },
    data: { domainId: "bdom_1", host: "store.acme.test", purpose: "store", graceUntil: "2026-11-09T00:00:00.000Z" },
  },
  "domain.certificate_failed": {
    subject: { type: "domain_certificate", ref: "crt_1", name: "store.acme.test" },
    data: { certificateId: "crt_1", host: "store.acme.test", error: "the validation of store.acme.test failed" },
  },
  "domain.failed": {
    subject: { type: "brand_domain", ref: "bdom_1", name: "store.acme.test" },
    data: { domainId: "bdom_1", host: "store.acme.test", purpose: "portal", graceUntil: null },
  },
  "sales.contact_received": {
    subject: { type: "sales_contact", ref: "slc_1", name: "Ada Lovelace" },
    data: {
      salesContactId: "slc_1",
      productName: "Acme Server",
      email: "ada@globex.test",
      company: "Globex",
      planHint: "business",
    },
  },
  "payment.failed": {
    subject: { type: "customer", ref: "cus_1", name: "Globex" },
    data: {
      subscriptionId: "sub_1",
      stripeSubscriptionId: "sub_stripe_1",
      licenseId: "lic_1",
      message: "card_declined",
    },
  },
  "license.document_rejected": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", cause: "too_large" },
  },
  "license.limit_clamped": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { licenseId: "lic_1", limits: [{ limit: "seats", requested: 500, signed: 100 }] },
  },
  "chat.integration_failed": {
    subject: { type: "chat_integration", ref: "chi_1", name: "Sales channel" },
    data: { integrationId: "chi_1", provider: "slack", reason: "webhook_not_found" },
  },
  "siem.destination_failing": {
    subject: { type: "siem_destination", ref: "siem_1", name: "Splunk production" },
    data: { destinationId: "siem_1", provider: "splunk", reason: "http_503", attempts: 6 },
  },
  "emission_report.missing": {
    subject: { type: "reseller", ref: "rsl_1", name: "Acme Partners" },
    data: { resellerId: "rsl_1", period: "2026-09" },
  },
  "kms_key.failed": {
    subject: { type: "kms_key", ref: "kms_1", name: "issuer-mldsa" },
    data: {
      provider: "pkcs11",
      mldsaKeyRef: "issuer-mldsa",
      ed25519KeyRef: "issuer-ed25519",
      code: "kms_unavailable",
    },
  },
  "certificate.expiring": {
    subject: { type: "product", ref: "prod_1", name: "Acme Server" },
    severity: "warning",
    data: { kind: "issuer", productName: "Acme Server", daysLeft: 12, expiresAt: "2026-11-09T00:00:00.000Z" },
  },
  "webhook.delivery_failed": {
    subject: { type: "webhook", ref: "wh_1", name: "Billing" },
    data: {
      webhookId: "wh_1",
      deliveryId: "whd_1",
      eventAction: "license.created",
      host: "billing.example.test",
      attempts: 5,
      status: 500,
    },
  },
  "stripe.connection_lost": {
    subject: { type: "stripe_connection", ref: "stc_1", name: "acct_1" },
    data: {
      connectionId: "stc_1",
      accountId: "acct_1",
      reason: "key_rejected",
      subscriptions: 2,
      firstUnsyncedEnd: "2026-11-09T00:00:00.000Z",
    },
  },
  "provider.event_mismatch": {
    subject: { type: "payment_provider", ref: "ppv_1", name: "Acme Inc" },
    data: { providerId: "ppv_1", purchaseRef: "sub_1", reason: "mapping_disabled" },
  },
  "provider.events_unmapped": {
    subject: { type: "payment_provider", ref: "ppv_1", name: "Acme Inc" },
    data: { providerId: "ppv_1", count: 2 },
  },
  "order.mismatch": {
    subject: { type: "order", ref: "ord_1", name: "Globex" },
    data: { orderId: "ord_1", reason: "plan_archived", isRetryable: true, amount: 4900, currency: "usd" },
  },
  "subscription.sync_failed": {
    subject: { type: "subscription", ref: "sub_1", name: "sub_stripe_1" },
    data: { subscriptionId: "sub_1", stripeSubscriptionId: "sub_stripe_1", licenseId: "lic_1", hours: 24 },
  },
  "subscription.cancel_failed": {
    subject: { type: "subscription", ref: "sub_stripe_1", name: "sub_stripe_1" },
    data: { stripeSubscriptionId: "sub_stripe_1", licenseId: "lic_1", orderId: null, hours: 24 },
  },
  "payment.refunded": {
    subject: { type: "charge", ref: "ch_1", name: "ch_1" },
    data: { chargeId: "ch_1", licenseId: "lic_1", amount: 99000, amountRefunded: 99000, outcome: "suspended" },
  },
  "payment.disputed": {
    subject: { type: "charge", ref: "ch_1", name: "ch_1" },
    data: { chargeId: "ch_1", licenseId: "lic_1", reason: "fraudulent", isSuspended: true },
  },
  "trial.converted": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: {
      trialId: "trl_1",
      licenseId: "lic_1",
      productName: "Acme Server",
      endsAt: "2026-11-09T00:00:00.000Z",
      to: "store",
    },
  },
  "trial.ending": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: {
      trialId: "trl_1",
      licenseId: "lic_1",
      productName: "Acme Server",
      endsAt: "2026-11-09T00:00:00.000Z",
      daysLeft: 3,
    },
  },
  "trial.expired": {
    subject: { type: "license", ref: "lic_1", name: "Globex" },
    data: { trialId: "trl_1", licenseId: "lic_1", productName: "Acme Server", endsAt: "2026-11-09T00:00:00.000Z" },
  },
  "payment_link.paid": {
    subject: { type: "customer", ref: "cus_1", name: "Globex" },
    data: { paymentLinkId: "mkpl_1", orderId: "ord_1", productName: "Acme Server" },
  },
  "payment_link.expired": {
    subject: { type: "customer", ref: "cus_1", name: "Globex" },
    data: { paymentLinkId: "mkpl_1", productName: "Acme Server", expiresAt: "2026-11-09T00:00:00.000Z" },
  },
  "backup.failed": {
    subject: { type: "instance", ref: "backups", name: "Backups" },
    data: { destination: "Offsite", reason: "authentication_failed" },
  },
  "update.available": {
    subject: { type: "instance", ref: "instance", name: "1.4.0" },
    data: { version: "1.4.0", priority: "urgent" },
  },
  "update.security_available": {
    subject: { type: "instance", ref: "instance", name: "1.4.0" },
    data: { version: "1.4.0" },
  },
  "update.succeeded": {
    subject: { type: "instance", ref: "instance", name: "1.4.0" },
    data: { version: "1.4.0", warnings: ["offsite_backup_failed"] },
  },
  "update.failed": {
    subject: { type: "instance", ref: "instance", name: "1.4.0" },
    data: { version: "1.4.0", status: "rolled_back", failureCode: "migration_failed" },
  },
  "update.checks_failing": {
    subject: { type: "instance", ref: "instance", name: "updates" },
    data: { failedChecks: 24 },
  },
} as const;

export async function vendorWith(harness: Harness, roles: readonly NonNullable<TestPrincipal["role"]>[]) {
  const vendorId = fixtureId(random, "ven_");
  const as = (role: TestPrincipal["role"], extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    role,
    ...extra,
  });
  for (const role of roles) {
    await harness.request(as(role), "GET", "/v1/me");
  }
  return { vendorId, as, userId: (role: NonNullable<TestPrincipal["role"]>) => tenantUserId(vendorId, role) };
}

export function emit<T extends keyof typeof SAMPLES>(
  harness: Harness,
  vendorId: string,
  type: T,
  extra: Partial<Pick<NoticeEventInput<T>, "resellerId" | "mode" | "dedupeKey" | "at" | "groupKey" | "severity">> = {},
) {
  const sample = SAMPLES[type];
  return harness.db.transaction((tx) =>
    emitNotice(tx, {
      type,
      vendorId,
      resellerId: null,
      subject: sample.subject,
      data: sample.data as never,
      severity: "severity" in sample ? sample.severity : undefined,
      dedupeKey: `${type}:${random.bytes(4).toString("hex")}`,
      at: harness.clock.now(),
      ...extra,
    } as NoticeEventInput<T>),
  );
}

export async function outboxOf(harness: Harness, vendorId: string | null) {
  const rows = await harness.db.select().from(emailOutbox);
  const mine = rows.filter((row) => row.vendorId === vendorId);
  return Promise.all(
    mine.map(async (row) => ({
      row,
      mail: JSON.parse(
        await harness.deps.secrets.open(
          harness.db,
          row.vendorId ? { vendorId: row.vendorId } : "instance",
          row.payloadEnc,
          `email_outbox:${row.id}`,
        ),
      ) as {
        to: string;
        subject: string;
        text: string;
        html: string;
        fromName: string | null;
        fromAddress?: string | null;
        replyTo: string | null;
      },
    })),
  );
}
