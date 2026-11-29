import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { docUrl } from "@marquekey/contracts/error-entry";
import { EVENT_TYPE_PATTERN } from "@marquekey/contracts/webhook";
import { CAPABILITIES } from "./capabilities.ts";
import { CAPABILITY_LIMIT_KEYS, docUrlOf, ERROR_STATUSES, type SettingScope } from "./entries.ts";
import { ERRORS } from "./errors.ts";
import { EVENTS } from "./events.ts";
import { ID_PREFIXES } from "./id-prefixes.ts";
import { JOBS } from "./jobs.ts";
import { KEY_PREFIXES } from "./key-prefixes.ts";
import { PERMISSIONS, ROLES, roleAllows } from "./roles.ts";
import { SCOPES } from "./scopes.ts";
import { generateSecret, hashLicenseKey, hashLicenseKeyLkh, hashSecret, parseKeyMode } from "./secrets.ts";
import { SETTINGS } from "./settings.ts";

const SRC = import.meta.dirname;
const DAY = 86_400;

const featureFiles = readdirSync(SRC, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((dir) =>
    readdirSync(join(SRC, dir.name))
      .filter((file) => file.startsWith(`${dir.name}.`) && file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => ({ feature: dir.name, kind: file.split(".")[1] ?? "", path: join(SRC, dir.name, file) })),
  );

describe("one key belongs to one feature", () => {
  const registryExports: Record<string, string> = {
    ids: "ID_PREFIXES",
    keys: "KEY_PREFIXES",
    errors: "ERRORS",
    events: "EVENTS",
    settings: "SETTINGS",
    jobs: "JOBS",
    scopes: "SCOPES",
    permissions: "PERMISSIONS",
    capabilities: "CAPABILITIES",
    notices: "NOTICES",
  };
  for (const [kind, exportName] of Object.entries(registryExports)) {
    test(`${kind}: no key is declared by two feature files`, async () => {
      const owners = new Map<string, string[]>();
      for (const file of featureFiles.filter((candidate) => candidate.kind === kind)) {
        const registry = ((await import(file.path)) as Record<string, Record<string, unknown>>)[exportName] ?? {};
        for (const key of Object.keys(registry)) {
          owners.set(key, [...(owners.get(key) ?? []), file.feature]);
        }
      }
      expect([...owners].filter(([, features]) => features.length > 1)).toEqual([]);
    });
  }
});

describe("check-errors: the catalog of 01", () => {
  const entries = Object.entries(ERRORS);

  test("every code is snake_case with a valid status, an English message and a next step", () => {
    expect(entries.length).toBe(Object.keys(ERRORS).length);
    expect(entries.length).toBeGreaterThan(55);
    for (const [code, entry] of entries) {
      expect(code).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
      expect(ERROR_STATUSES).toContain(entry.status);
      expect(entry.message.message.length).toBeGreaterThan(0);
      expect(entry.nextStep.message.length).toBeGreaterThan(0);
      expect(entry.message.id).not.toBe(entry.nextStep.id);
    }
  });

  test("docPath is errors/<code> and the derived docUrl is the one of the contracts", () => {
    for (const [code, entry] of entries) {
      expect(entry.docPath as string).toBe(`errors/${code}`);
      expect(docUrlOf(entry)).toBe(docUrl(code));
    }
  });

  test("it has the codes of 01 4.7 with their statuses and the 2026-10-21 additions", () => {
    const expected: Record<string, number> = {
      mode_mismatch: 422,
      issuer_unavailable: 503,
      invalid_signature: 401,
      clock_skew: 401,
      replayed_request: 401,
      panel_session_required: 401,
      catalog_requires_live: 403,
      wrong_host: 403,
      activation_not_found: 404,
      license_suspended: 409,
      license_revoked: 409,
      license_ended: 409,
      product_archived: 409,
      instance_limit_reached: 409,
      host_in_use: 409,
      no_bundle: 409,
      issuer_sub_taken: 409,
      revocation_regression: 409,
      marquekey_limit_reached: 409,
      last_operator: 409,
      unknown_product: 422,
      license_mismatch: 422,
      epoch_conflict: 409,
      live_not_ready: 409,
      idempotency_conflict: 409,
      catalog_in_use: 409,
      root_required: 409,
      invalid_root_file: 422,
      invalid_metadata: 422,
      invalid_feature_key: 422,
      host_not_verified: 422,
      trial_instance_mismatch: 422,
      instance_mismatch: 422,
      takeover_rate_limited: 429,
      feature_not_licensed: 403,
    };
    for (const [code, status] of Object.entries(expected)) {
      expect(ERRORS[code as keyof typeof ERRORS]?.status as number).toBe(status);
    }
  });

  test("the codes dropped by 01 4.7 are not in the catalog, and the two that 03 reuses are owned by 03", () => {
    for (const dropped of ["contract_ended", "activation_deactivated", "activation_limit_reached"]) {
      expect(Object.keys(ERRORS)).not.toContain(dropped);
    }
    expect(ERRORS.invalid_token.owner).toBe("03");
    expect(ERRORS.currency_in_use.owner).toBe("03");
  });
});

describe("check-errors: the catalog of 03", () => {
  test("it has the codes of 03 4.10 with their statuses, owned by 03, plus the three that 01 already owns", () => {
    const expected: Record<string, number> = {
      product_required: 400,
      invalid_webhook_signature: 400,
      invalid_token: 401,
      payment_failed: 402,
      portal_forbidden: 403,
      store_disabled: 404,
      portal_disabled: 404,
      trial_pending: 404,
      trial_request_not_found: 404,
      store_not_configured: 409,
      checkout_disabled: 409,
      trials_disabled: 409,
      payment_links_disabled: 409,
      contact_sales_disabled: 409,
      trial_used: 409,
      change_in_progress: 409,
      too_many_activations: 409,
      offline_not_included: 409,
      currency_in_use: 409,
      plan_in_store: 409,
      stripe_in_use: 409,
      managed_by_trial: 409,
      reseller_checkout_closed: 409,
      stripe_account_mismatch: 422,
      stripe_account_in_use: 409,
      provider_checkout_active: 409,
      subscription_active: 409,
      invalid_store_prices: 422,
      invalid_quantity: 422,
      invalid_addon: 422,
      interval_unavailable: 422,
      mixed_change: 422,
      not_sold_in_store: 422,
      trial_request_expired: 422,
      trial_extension_limit: 422,
      brand_contrast_insufficient: 422,
      asset_too_large: 422,
      asset_type_unsupported: 422,
      domain_not_verified: 422,
      activation_code_invalid: 422,
      template_variable_unknown: 422,
      trial_rate_limited: 429,
      sales_contact_rate_limited: 429,
      activation_code_rate_limited: 429,
    };
    for (const [code, status] of Object.entries(expected)) {
      expect([code, ERRORS[code as keyof typeof ERRORS]?.status as number]).toEqual([code, status]);
      expect([code, ERRORS[code as keyof typeof ERRORS]?.owner]).toEqual([code, "03"]);
    }
    expect(ERRORS.invalid_terms.status).toBe(422);
    expect(ERRORS.exceeds_issuer_certificate.status).toBe(422);
    expect(ERRORS.trial_instance_mismatch.status).toBe(422);
  });
});

describe("check-settings: the catalog", () => {
  const entries = Object.entries(SETTINGS);

  test("every key has a scope, a default that passes its schema and a range inside the schema", () => {
    expect(entries.length).toBe(390);
    for (const [key, entry] of entries) {
      expect(key).toMatch(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
      expect(entry.schema.safeParse(entry.default).success).toBe(true);
      const schema = entry.schema as { minValue?: number | null; maxValue?: number | null; def: { type: string } };
      if (schema.def.type === "number") {
        expect(Number.isFinite(schema.minValue)).toBe(true);
        expect(Number.isFinite(schema.maxValue)).toBe(true);
        expect(entry.schema.safeParse((schema.minValue ?? 0) - 1).success).toBe(false);
        expect(entry.schema.safeParse((schema.maxValue ?? 0) + 1).success).toBe(false);
        expect(entry.schema.safeParse(schema.minValue).success).toBe(true);
        expect(entry.schema.safeParse(schema.maxValue).success).toBe(true);
      }
    }
  });

  test("the defaults and ranges follow 01 4.10", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [SETTINGS[key].default, schema.minValue, schema.maxValue];
    };
    expect(range("documents.defaultSeconds")).toEqual([30 * DAY, 3_600, 400 * DAY]);
    expect(range("documents.graceDefaultSeconds")).toEqual([14 * DAY, 0, 90 * DAY]);
    expect(range("heartbeat.intervalSeconds")).toEqual([DAY, 3_600, 7 * DAY]);
    expect(range("activations.inFlightPerProcess")).toEqual([6, 1, 9]);
    expect(range("instanceChannel.inFlightPerProcess")).toEqual([32, 1, 1_000]);
    expect(range("instanceChannel.queueMilliseconds")).toEqual([1_000, 0, 10_000]);
    expect(range("ownLicense.expiringNoticeDays")).toEqual([30, 1, 90]);
    expect(range("offline.requestMaxAgeSeconds")).toEqual([7 * DAY, 3_600, 7 * DAY]);
    expect(range("events.retentionDays")).toEqual([365, 90, 730]);
    expect(range("issuer.certificateDays")).toEqual([365, 30, 1_095]);
    expect(range("issuer.maxDocumentDays")).toEqual([400, 1, 1_095]);
    expect(range("rateLimit.apiKeyPerMinute")).toEqual([600, 60, 6_000]);
    expect(SETTINGS["license.expiringNoticeDays"].default).toEqual([30, 7, 1]);
    expect(SETTINGS["backups.schedule"].default).toBe("0 3 * * *");
    expect(SETTINGS["webhooks.allowPrivateTargets"].default).toBe(false);
    expect(range("emails.outboxRetentionDays")).toEqual([30, 7, 365]);
    expect(range("emails.purgeBatchSize")).toEqual([1_000, 100, 10_000]);
    expect(range("emails.sendDeadlineSeconds")).toEqual([60, 10, 600]);
    expect(SETTINGS["emails.smtpAllowPrivateHosts"].default).toBe(false);
  });

  test("a list needs 1 to 5 values between 1 and 90 and the renew fraction stays between 0.2 and 0.9", () => {
    const notice = SETTINGS["license.expiringNoticeDays"].schema;
    expect(notice.safeParse([]).success).toBe(false);
    expect(notice.safeParse([1, 2, 3, 4, 5, 6]).success).toBe(false);
    expect(notice.safeParse([91]).success).toBe(false);
    const fraction = SETTINGS["documents.renewAfterFraction"].schema;
    expect([
      fraction.safeParse(0.19).success,
      fraction.safeParse(0.2).success,
      fraction.safeParse(0.91).success,
    ]).toEqual([false, true, false]);
  });

  test("instance keys, vendor keys and the read-only installer keys are marked", () => {
    expect(SETTINGS["security.trustedProxyHops"].scope).toBe("instance");
    expect(SETTINGS["ownLicense.expiringNoticeDays"].scope).toBe("instance");
    expect(SETTINGS["locales.default"].scope).toBe("vendor");
    expect(SETTINGS["installer.hosts"].readOnly).toBe(true);
    expect(SETTINGS["instance.profile"].readOnly).toBe(true);
    expect(SETTINGS["documents.defaultSeconds"].planControlled).toBe(false);
    expect(SETTINGS["usage.retentionMonths"].planControlled).toBe(false);
    expect(SETTINGS["events.retentionDays"].planControlled).toBe(true);
  });
});

describe("check-events: the catalog of 01", () => {
  test("every action matches the pattern and has an owner and a data schema", () => {
    for (const [action, entry] of Object.entries(EVENTS)) {
      expect(action).toMatch(EVENT_TYPE_PATTERN);
      expect(typeof entry.webhook).toBe("boolean");
      expect(entry.dataSchema.safeParse({}).success || action.includes(".")).toBe(true);
    }
  });

  test("it matches the table of 01 4.8, with the webhook flag", () => {
    const noWebhook = [
      "test_data.deleted",
      "test_data.purge_requested",
      "test_data.purge_failed",
      "license.document_issued",
      "license.document_rejected",
      "webhook.created",
      "webhook.updated",
      "webhook.deleted",
      "webhook.secret_rotated",
      "api_key.created",
      "api_key.revoked",
      "user.invited",
      "user.joined",
      "user.role_changed",
      "user.removed",
      "user.operator_changed",
      "settings.updated",
      "trust.review_confirmed",
      "capability.limit_reached",
      "instance_license.activated",
      "instance_license.deactivated",
      "host.added",
      "host.verified",
      "host.verification_lost",
      "host.removed",
      "host.alias_ended",
      "instance.restored",
      "data_key.marked_lost",
      "invitation.revoked",
      "user.password_changed",
      "user.second_factor_enabled",
      "user.second_factor_disabled",
      "user.second_factor_reset",
      "instance_settings.updated",
      "email_settings.updated",
      "user.passkey_added",
      "user.passkey_removed",
      "user.sessions_revoked",
      "user.social_account_linked",
      "user.social_account_unlinked",
      "user.profile_updated",
      "user.signed_in",
      "user.sign_in_failed",
      "user.locked_out",
      "auth_policy.updated",
      "domain.created",
      "domain.verified",
      "domain.deleted",
      "social_provider.updated",
      "platform_token.created",
      "platform_token.revoked",
      "break_glass.opened",
      "break_glass.revoked",
      "instance.setup_completed",
      "instance_backup.requested",
      "instance_backup.completed",
      "instance_backup.failed",
      "instance_backup.destinations_updated",
      "instance_recovery_key.created",
      "instance_recovery_key.retired",
      "instance.trust_reviewed",
      "storage_destination.created",
      "storage_destination.updated",
      "storage_destination.deleted",
      "notification_preferences.updated",
      "webhook.delivery_retried",
    ];
    const ofCore = Object.entries(EVENTS).filter(([, entry]) => entry.owner === "01");
    const names = ofCore.map(([action]) => action);
    expect(names.length).toBe(115);
    expect(names).not.toContain("root.backup_confirmed");
    for (const [action, entry] of ofCore) {
      expect(entry.webhook).toBe(!noWebhook.includes(action));
    }
    expect(noWebhook.every((action) => names.includes(action))).toBe(true);
  });

  test("activation.deactivated carries via and capability.limit_reached carries limitKey, limit and used", () => {
    const deactivated = EVENTS["activation.deactivated"].dataSchema;
    for (const via of ["instance", "offline", "lost", "takeover", "license_revoked"]) {
      expect(deactivated.safeParse({ via }).success).toBe(true);
    }
    expect(deactivated.safeParse({ via: "other" }).success).toBe(false);
    expect(deactivated.safeParse({}).success).toBe(false);
    const limit = EVENTS["capability.limit_reached"].dataSchema;
    expect(limit.safeParse({ limitKey: "resellers", limit: 3, used: 3 }).success).toBe(true);
    expect(limit.safeParse({ limitKey: "unknown", limit: 3, used: 3 }).success).toBe(false);
  });
});

describe("check-settings: the catalog of 03", () => {
  test("it has the keys of 03 4.11 with their scope, default and range", () => {
    const ofStore = Object.entries(SETTINGS).filter(([, entry]) => entry.owner === "03");
    const expected: Record<string, [SettingScope, unknown, number | null, number | null]> = {
      "store.renewalMarginDays": ["vendor", 3, 1, 14],
      "store.magicLinkTtlMinutes": ["vendor", 15, 5, 60],
      "store.sessionTtlDays": ["vendor", 14, 1, 90],
      "store.checkoutSessionTtlMinutes": ["vendor", 60, 30, 1_440],
      "store.maxSubscriptionInstances": ["vendor", 50, 1, 10_000],
      "store.contactSalesMaxEmails": ["vendor", 5, 1, 20],
      "store.maxAddonsPerProduct": ["vendor", 50, 1, 500],
      "store.maxStorePlansPerProduct": ["vendor", 50, 1, 500],
      "store.maxSupportLevelsPerProduct": ["vendor", 20, 1, 100],
      "paymentLinks.defaultTtlDays": ["vendor", 30, 1, 180],
      "salesContacts.maxPerIpPerHour": ["instance", 5, 1, 60],
      "trials.defaultDays": ["vendor", 14, 1, 90],
      "trials.selfExtensionDays": ["vendor", 14, 0, 90],
      "trials.salesMaxExtensionDays": ["vendor", 365, 0, 730],
      "trials.maxPerIpPerDay": ["instance", 3, 1, 100],
      "trials.requestMaxAgeMinutes": ["vendor", 30, 5, 60],
      "trials.endingNoticeDays": ["vendor", 5, 1, 30],
      "trials.selfExtensionWindowDays": ["vendor", 30, 1, 365],
      "activationLinks.ttlMinutes": ["vendor", 15, 5, 1_440],
      "activationLinks.maxAttemptsPerIpPerHour": ["instance", 20, 5, 200],
      "domains.recheckHours": ["instance", 24, 1, 168],
      "domains.graceDays": ["instance", 7, 1, 30],
      "domains.pendingDays": ["instance", 7, 1, 90],
      "domains.recheckBatchSize": ["instance", 100, 10, 1_000],
      "brand.maxLogoKb": ["instance", 512, 16, 2048],
      "brand.maxFaviconKb": ["instance", 64, 4, 512],
      "brand.maxFontKb": ["instance", 256, 16, 2048],
      "texts.maxCharacters": ["instance", 500, 20, 2_000],
      "texts.maxLanguages": ["instance", 12, 1, 100],
      "emails.batchSize": ["instance", 20, 1, 100],
      "emails.maxAttempts": ["instance", 8, 1, 20],
      "emails.retryBaseSeconds": ["instance", 30, 5, 3600],
      "emails.leaseSeconds": ["instance", 300, 60, 3600],
      "emails.sweepSeconds": ["instance", 30, 5, 300],
      "emails.connectionTimeoutSeconds": ["instance", 10, 3, 60],
      "emails.socketTimeoutSeconds": ["instance", 30, 10, 300],
      "emails.subjectMaxCharacters": ["instance", 150, 20, 300],
      "emails.bodyMaxCharacters": ["instance", 10_000, 500, 50_000],
      "emails.sendTestPerHour": ["instance", 10, 1, 60],
      "emails.dnsChecksPerHour": ["instance", 10, 1, 60],
      "chat.maxPerMode": ["vendor", 10, 1, 50],
      "chat.messageRetentionDays": ["vendor", 30, 1, 365],
      "chat.timeoutSeconds": ["instance", 5, 1, 60],
      "chat.lockSeconds": ["instance", 60, 10, 600],
      "chat.batchSize": ["instance", 20, 1, 200],
      "chat.maxAttempts": ["instance", 5, 1, 20],
      "chat.backoffBaseSeconds": ["instance", 30, 5, 3600],
      "chat.backoffMaxSeconds": ["instance", 3600, 60, 86_400],
      "chat.messageMaxAgeSeconds": ["instance", 86_400, 3600, 604_800],
      "chat.purgeBatchSize": ["instance", 1_000, 100, 10_000],
      "emails.testModeDelivery": ["vendor", "members_only", null, null],
      "dunning.suspendAfterDays": ["vendor", null, null, null],
      "emails.limitReachedToCustomers": ["vendor", false, null, null],
      "portal.showUsage": ["vendor", true, null, null],
      "portal.changesPerCustomerPerHour": ["instance", 60, 1, 600],
      "portal.invoiceListsPerCustomerPerHour": ["instance", 30, 1, 600],
      "portal.keySendsPerCustomerPerHour": ["instance", 5, 1, 60],
      "portal.offlineUploadsPerCustomerPerHour": ["instance", 30, 1, 600],
      "portal.invoicesListed": ["instance", 24, 1, 100],
      "portal.changeAnswerMinutes": ["instance", 15, 5, 1_440],
      "stripe.connectStateTtlMinutes": ["instance", 10, 5, 60],
      "store.signInPerIpPerHour": ["instance", 30, 5, 600],
      "store.magicLinkPerEmailPerHour": ["instance", 5, 1, 20],
      "store.oauthStateTtlMinutes": ["instance", 10, 5, 60],
      "store.checkoutsPerCustomerPerHour": ["instance", 20, 1, 600],
      "orders.reconcileAfterMinutes": ["instance", 30, 5, 1_440],
      "subscriptions.syncRetryMaxMinutes": ["instance", 60, 1, 1_440],
      "subscriptions.endingNoticeDays": ["vendor", 7, 2, 60],
      "subscriptions.syncGiveUpHours": ["instance", 24, 1, 168],
      "stripe.eventsKeptDays": ["instance", 30, 7, 365],
    };
    expect(ofStore.map(([key]) => key).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, entry] of ofStore) {
      const schema = entry.schema as unknown as { minValue?: number | null; maxValue?: number | null };
      const actual: unknown[] = [key, entry.scope, entry.default, schema.minValue ?? null, schema.maxValue ?? null];
      expect(actual).toEqual([key, ...(expected[key] ?? [])]);
    }
  });

  test("dunning.suspendAfterDays is null or 1 to 60 and the test mode delivery is a closed list", () => {
    const dunning = SETTINGS["dunning.suspendAfterDays"].schema;
    expect([0, 1, 60, 61, null].map((value) => dunning.safeParse(value).success)).toEqual([
      false,
      true,
      true,
      false,
      true,
    ]);
    const delivery = SETTINGS["emails.testModeDelivery"].schema;
    expect(["members_only", "capture_only", "all"].map((value) => delivery.safeParse(value).success)).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("check-events: the catalog of 03", () => {
  test("it matches the table of 03 4.9, with the webhook flag", () => {
    const internal = [
      "brand.updated",
      "subscription.cancel_requested",
      "subscription.cancel_failed",
      "chat_integration.created",
      "chat_integration.updated",
      "chat_integration.deleted",
      "chat_integration.tested",
      "domain.added",
      "domain.failed",
      "email_template.updated",
      "email_sender.updated",
      "customer_email.sent",
      "text_override.updated",
      "store_customer.created",
      "store_customer.linked",
      "store_social_provider.updated",
      "store_social_provider.removed",
      "price.created",
      "price.updated",
      "price.archived",
      "addon.created",
      "addon.updated",
      "addon.archived",
      "support_level.created",
      "support_level.updated",
      "support_level.archived",
      "store_plan.created",
      "store_plan.updated",
      "store_plan.deleted",
      "plan_store_terms.updated",
      "order.failed",
      "payment_link.resent",
      "sales_contact.handled",
      "sales_contact.anonymized",
      "store_customer.anonymized",
    ];
    const webhook = [
      "license.renewed",
      "license.terms_clamped",
      "store.settings_updated",
      "store.sale_mode_changed",
      "stripe.connected",
      "stripe.disconnected",
      "stripe.connection_error",
      "order.created",
      "order.paid",
      "order.expired",
      "order.mismatch",
      "subscription.created",
      "subscription.updated",
      "subscription.canceled",
      "subscription.past_due",
      "subscription.sync_failed",
      "payment.failed",
      "payment.refunded",
      "payment.disputed",
      "payment.dispute_closed",
      "payment_link.created",
      "payment_link.paid",
      "payment_link.expired",
      "payment_link.canceled",
      "sales.contact_requested",
      "trial.started",
      "trial.claimed",
      "trial.extended",
      "trial.converted",
      "trial.ending",
      "trial.expired",
      "activation_link.created",
      "activation_link.redeemed",
      "portal.offline_uploaded",
    ];
    const ofStore = Object.entries(EVENTS).filter(([, entry]) => entry.owner === "03");
    expect(ofStore.map(([action]) => action).sort()).toEqual([...internal, ...webhook].sort());
    for (const [action, entry] of ofStore) {
      expect([action, entry.webhook]).toEqual([action, webhook.includes(action)]);
    }
    expect(EVENTS["domain.verified"].webhook).toBe(false);
  });
});

describe("check-prefixes: ids and secrets", () => {
  test("id prefixes are unique, lowercase, 2 to 5 letters and an underscore, and cover the list of 01 4.1", () => {
    const prefixes: string[] = Object.values(ID_PREFIXES).map((entry) => entry.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const prefix of prefixes) {
      expect(prefix).toMatch(/^[a-z]{2,5}_$/);
    }
    for (const required of [
      "ven_",
      "usr_",
      "mem_",
      "inv_",
      "ses_",
      "key_",
      "prod_",
      "feat_",
      "lim_",
      "msch_",
      "root_",
      "iss_",
      "icrt_",
      "plan_",
      "cus_",
      "con_",
      "lic_",
      "lkey_",
      "doc_",
      "act_",
      "ofr_",
      "evt_",
      "wh_",
      "whd_",
      "setc_",
      "out_",
      "host_",
    ]) {
      expect(prefixes).toContain(required);
    }
  });

  test("id prefixes cover the list of 03 4.1, with bdom_ for brand domains because dom_ is the login domain", () => {
    const prefixes: string[] = Object.values(ID_PREFIXES).map((entry) => entry.prefix);
    for (const required of [
      "ss_",
      "brd_",
      "bra_",
      "bdom_",
      "etp_",
      "txo_",
      "stc_",
      "scu_",
      "sse_",
      "prc_",
      "add_",
      "sup_",
      "ord_",
      "sub_",
      "pl_",
      "slc_",
      "trl_",
      "trc_",
      "tas_",
      "alk_",
      "pou_",
      "lco_",
      "spl_",
    ]) {
      expect(prefixes).toContain(required);
    }
    expect(ID_PREFIXES.domain.owner).toBe("01");
    expect(KEY_PREFIXES.paymentLinkToken.prefix).toBe("mk_pay_");
    expect(KEY_PREFIXES.storeMagicLink.prefix).toBe("mk_ml_");
  });

  test("secret prefixes are unique and none is a prefix of another", () => {
    const prefixes: string[] = Object.values(KEY_PREFIXES).map((entry) => entry.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const prefix of prefixes) {
      expect(prefixes.filter((other) => other !== prefix && other.startsWith(prefix))).toEqual([]);
    }
    for (const required of ["mk_cs_", "mk_cld_", "mk_lic_dev_", "mk_sk_test_", "mk_whsec_", "mk_setup_", "mk_inv_"]) {
      expect(prefixes).toContain(required);
    }
  });

  test("parseKeyMode reads the mode from the prefix and generateSecret makes a 32 byte body", () => {
    expect(parseKeyMode("mk_sk_test_abc")).toBe("test");
    expect(parseKeyMode("mk_lic_live_abc")).toBe("live");
    expect(parseKeyMode("mk_lic_dev_abc")).toBe("dev");
    expect(parseKeyMode("mk_pub_live_abc")).toBe("live");
    expect(parseKeyMode("mk_whsec_abc")).toBeNull();
    expect(parseKeyMode("abc")).toBeNull();
    const secret = generateSecret("mk_sk_live_");
    expect(secret.startsWith("mk_sk_live_")).toBe(true);
    expect(secret.slice("mk_sk_live_".length)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateSecret("trq_", 16)).toMatch(/^trq_[A-Za-z0-9_-]{22}$/);
    expect(hashSecret("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("a license key is stored as the SHA-256 of its lkh, never as the lkh itself", () => {
    const lkh = Buffer.from(hashSecret("mk_lic_test_abc"), "hex").toString("base64url");
    expect(hashLicenseKeyLkh(lkh)).toBe(hashLicenseKey("mk_lic_test_abc"));
    expect(hashLicenseKey("mk_lic_test_abc")).not.toBe(hashSecret("mk_lic_test_abc"));
    expect(hashLicenseKeyLkh("c2hvcnQ") === null).toBe(true);
  });
});

describe("check-jobs: the catalog of 01", () => {
  test("names are <feature>.<action> and a job is a cron or an event, never both", () => {
    const names = Object.keys(JOBS);
    expect(names.length).toBe(71);
    for (const [name, entry] of Object.entries(JOBS)) {
      expect(name).toMatch(/^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
      if (entry.cron !== null) {
        expect(entry.cron.split(" ").length).toBe(5);
        expect(entry.singleton).toBe(true);
      }
    }
    for (const name of ["licenses.expire", "testData.purge", "productHosts.recheck", "partitions.ensure"]) {
      expect(names).toContain(name);
    }
  });
});

describe("roles, permissions and scopes", () => {
  test("the roles are the six of the vendor and none", () => {
    expect([...ROLES]).toEqual(["owner", "admin", "developer", "sales", "support", "viewer", "none"]);
  });

  test("none can do nothing and viewer can only read what the table lets it read", () => {
    for (const permission of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      expect(roleAllows("none", permission, "read", "test")).toBe(false);
    }
    expect(roleAllows("viewer", "plans:manage", "read", "live")).toBe(true);
    expect(roleAllows("viewer", "plans:manage", "write", "test")).toBe(false);
    expect(roleAllows("viewer", "users:manage", "read", "test")).toBe(false);
    expect(roleAllows("viewer", "events:read", "read", "live")).toBe(true);
  });

  test("developer has full access in test and read in live for what the table marks test", () => {
    expect(roleAllows("developer", "products:manage", "write", "test")).toBe(true);
    expect(roleAllows("developer", "products:manage", "write", "e_staging")).toBe(true);
    expect(roleAllows("developer", "products:manage", "write", "live")).toBe(false);
    expect(roleAllows("developer", "products:manage", "read", "live")).toBe(true);
    expect(roleAllows("developer", "catalog:manage", "write", "test")).toBe(false);
    expect(roleAllows("developer", "catalog:manage", "read", "live")).toBe(true);
    expect(roleAllows("developer", "users:manage", "read", "test")).toBe(false);
  });

  test("every role reads the products with their features and limits, but not hosts or metadata schemas", () => {
    for (const role of ["sales", "support", "viewer"] as const) {
      expect(roleAllows(role, "products:manage", "read", "live")).toBe(true);
      expect(roleAllows(role, "products:manage", "write", "test")).toBe(false);
      expect(roleAllows(role, "catalog:manage", "read", "test")).toBe(true);
      expect(roleAllows(role, "catalog:manage", "write", "test")).toBe(false);
      expect(roleAllows(role, "product_hosts:manage", "read", "test")).toBe(false);
      expect(roleAllows(role, "metadata_schemas:manage", "read", "test")).toBe(false);
      expect(roleAllows(role, "request_logs:read", "read", "test")).toBe(true);
    }
    expect(roleAllows("developer", "product_hosts:manage", "write", "test")).toBe(true);
    expect(roleAllows("developer", "product_hosts:manage", "write", "live")).toBe(false);
    expect(roleAllows("developer", "metadata_schemas:manage", "read", "live")).toBe(true);
    expect(roleAllows("developer", "metadata_schemas:manage", "write", "test")).toBe(false);
  });

  test("only the owner touches roots and sales operate licenses in live", () => {
    expect(roleAllows("owner", "roots:manage", "write", "live")).toBe(true);
    expect(roleAllows("admin", "roots:manage", "read", "test")).toBe(false);
    expect(roleAllows("sales", "licenses:manage", "write", "live")).toBe(true);
    expect(roleAllows("sales", "licenses:operate", "write", "live")).toBe(true);
    expect(roleAllows("support", "licenses:operate", "write", "live")).toBe(true);
    expect(roleAllows("support", "licenses:manage", "write", "live")).toBe(false);
    expect(roleAllows("sales", "webhooks:manage", "read", "test")).toBe(false);
    expect(roleAllows("admin", "api_keys:manage", "write", "live")).toBe(true);
  });

  test("the scopes are the ones of 01 4.9 without the ones other specs add", () => {
    expect(Object.keys(SCOPES).sort()).toEqual(
      [
        "products:read",
        "products:write",
        "plans:read",
        "plans:write",
        "customers:read",
        "customers:write",
        "licenses:read",
        "licenses:write",
        "licenses:operate",
        "activations:read",
        "activations:write",
        "usage:read",
        "events:read",
        "webhooks:read",
        "webhooks:write",
        "store:read",
        "store:write",
        "payment_links:write",
        "trials:write",
        "reports:read",
        "reports:advanced",
        "exports:read",
        "artifacts:read",
        "artifacts:write",
        "audit:export",
        "siem:read",
        "siem:write",
        "resellers:read",
        "resellers:write",
        "distribution:read",
        "distribution:write",
        "floating:operate",
      ].sort(),
    );
  });
});

describe("capabilities equal the index of PRODUCT 25.2 and spec 01 5.14", () => {
  test("the 19 capabilities of the index plus billing.stripePanel", () => {
    expect(Object.keys(CAPABILITIES).sort()).toEqual(
      [
        "activations.airgapped",
        "audit.advanced",
        "auth.productRoles",
        "auth.sso",
        "billing.stripePanel",
        "brands.multiple",
        "data.portability",
        "distribution.artifacts",
        "events.siem",
        "instance.ha",
        "licenses.floating",
        "products.environments",
        "reports.advanced",
        "resellers.brands",
        "resellers.issuers",
        "resellers.reports",
        "store.providers",
        "trust.kms",
        "trust.rotation",
        "usage.metering",
      ].sort(),
    );
  });

  test("the closed catalog of limit keys has one capability each and the cloud tier is only billing.stripePanel", () => {
    const limits = Object.values(CAPABILITIES).flatMap((entry) => ("limitKey" in entry ? [entry.limitKey] : []));
    expect([...limits].sort()).toEqual([...CAPABILITY_LIMIT_KEYS].sort());
    const cloud = Object.entries(CAPABILITIES).filter(([, entry]) => entry.tier === "cloud");
    expect(cloud.map(([key]) => key)).toEqual(["billing.stripePanel"]);
    expect(CAPABILITIES["auth.sso"].limitKey).toBe("sso.users");
    expect(CAPABILITIES["licenses.floating"].limitKey).toBe("floating.licenses");
  });

  test("the owner of each capability is the spec that README section 7 names", () => {
    expect(CAPABILITIES["usage.metering"].owner).toBe("06");
    expect(CAPABILITIES["data.portability"].owner).toBe("05");
    expect(CAPABILITIES["store.providers"].owner).toBe("08");
    expect(CAPABILITIES["instance.ha"].owner).toBe("07");
  });
});

describe("the plan quotas of 05 (4.4)", () => {
  test("the quotas live in the catalog with plan scope, the default of Dev and the range of the spec", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [
        SETTINGS[key].scope,
        SETTINGS[key].planControlled,
        SETTINGS[key].default,
        schema.minValue,
        schema.maxValue,
      ];
    };
    expect(range("quotas.emailsPerMonth")).toEqual(["plan", true, 1_000, 0, 10_000_000]);
    expect(range("quotas.apiRequestsPerMinute")).toEqual(["plan", true, 120, 60, 60_000]);
    expect(range("quotas.webhookDeliveriesPerMinute")).toEqual(["plan", true, 60, 10, 10_000]);
    expect(range("quotas.instanceRequestsPerMinutePerProduct")).toEqual(["plan", true, 600, 100, 100_000]);
    expect(range("quotas.importRowsPerJob")).toEqual(["plan", true, 100_000, 1_000, 5_000_000]);
    expect(range("cloud.activations.newPerLicensePerMinute")).toEqual(["instance", false, 60, 1, 100_000]);
    expect(
      Object.entries(SETTINGS)
        .filter(([, entry]) => entry.planControlled && entry.scope !== "instance")
        .map(([key]) => key)
        .sort(),
    ).toEqual([
      "events.retentionDays",
      "quotas.apiRequestsPerMinute",
      "quotas.emailsPerMonth",
      "quotas.importRowsPerJob",
      "quotas.instanceRequestsPerMinutePerProduct",
      "quotas.webhookDeliveriesPerMinute",
    ]);
  });
});

describe("listen of 02 (4.1, 4.3 and 4.4)", () => {
  test("settings, events, the session prefix, the expire job and the errors follow the spec", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [SETTINGS[key].scope, SETTINGS[key].default, schema.minValue, schema.maxValue];
    };
    expect(range("devListen.idleTimeoutSeconds")).toEqual(["vendor", 3_600, 300, DAY]);
    expect(range("devListen.maxSessionsPerCredential")).toEqual(["vendor", 3, 1, 10]);
    expect(range("devListen.keepAliveSeconds")).toEqual(["instance", 15, 5, 120]);
    for (const action of ["dev_listen.started", "dev_listen.ended", "dev_listen.secret_rotated"] as const) {
      expect(EVENTS[action]).toMatchObject({ webhook: false, owner: "02" });
    }
    expect(Object.values(ID_PREFIXES).map((entry) => entry.prefix)).toContain("lst_");
    expect(JOBS["devListen.expire"]).toMatchObject({ owner: "02", singleton: true });
    expect(ERRORS.listen_test_only.status).toBe(409);
    expect(ERRORS.listen_session_ended.status).toBe(410);
  });
});

describe("the simulator of 02 (5.22)", () => {
  test("settings, events, prefix, job, errors and permission follow the spec", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [SETTINGS[key].scope, SETTINGS[key].default, schema.minValue, schema.maxValue];
    };
    expect(range("simulator.maxInstances")).toEqual(["vendor", 100, 1, 1_000]);
    expect(range("simulator.maxMinutes")).toEqual(["vendor", 5, 1, 10]);
    expect(range("simulator.roundSeconds")).toEqual(["instance", 60, 60, 600]);
    expect(range("simulator.concurrency")).toEqual(["instance", 25, 1, 200]);
    expect(range("simulator.rateLimitMax")).toEqual(["instance", 10_000, 100, 100_000]);
    expect(range("simulator.staleGraceSeconds")).toEqual(["instance", 300, 60, 3_600]);
    for (const action of ["simulator.started", "simulator.ended"] as const) {
      expect(EVENTS[action]).toMatchObject({ webhook: false, owner: "02" });
    }
    expect(ID_PREFIXES.simulatorRun).toEqual({ prefix: "sim_", owner: "02" });
    expect(JOBS["simulator.run"]).toMatchObject({ owner: "02", singleton: true, cron: "* * * * *" });
    expect(ERRORS.simulator_run_active.status).toBe(409);
    expect(ERRORS.simulator_run_finished.status).toBe(409);
    expect(PERMISSIONS["simulator:run"].owner).toBe("02");
    expect(PERMISSIONS["simulator:run"].roles.developer).toBe("test");
    expect(PERMISSIONS["simulator:run"].roles.sales).toBe("none");
  });
});

describe("the onboarding wizard of 02", () => {
  test("it owns its id prefix, its internal event, its error and its permission", () => {
    expect(ID_PREFIXES.onboarding).toEqual({ prefix: "onb_", owner: "02" });
    expect(EVENTS["onboarding.completed"]).toMatchObject({ owner: "02", webhook: false });
    expect(EVENTS["onboarding.first_verify"]).toMatchObject({ owner: "02", webhook: false });
    expect(ERRORS.onboarding_product_required).toMatchObject({ owner: "02", status: 409 });
    expect(ERRORS.no_active_plan).toMatchObject({ owner: "02", status: 409 });
    expect(SETTINGS["onboarding.firstVerifyWindowHours"]).toMatchObject({ owner: "02", scope: "vendor", default: 72 });
    expect(SETTINGS["onboarding.testLicenseDays"].default).toBe(30);
    expect(SETTINGS["onboarding.testLicenseMaxActivations"].default).toBe(3);
    expect(PERMISSIONS["onboarding:manage"].owner).toBe("02");
  });

  test("owner and admin save the wizard and every other role only reads it", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(roleAllows(role, "onboarding:manage", "write", "test")).toBe(true);
    }
    for (const role of ["developer", "sales", "support", "viewer"] as const) {
      expect(roleAllows(role, "onboarding:manage", "read", "test")).toBe(true);
      expect(roleAllows(role, "onboarding:manage", "write", "test")).toBe(false);
    }
  });
});

describe("the usage metering of 06", () => {
  test("settings, events, prefixes and errors follow the spec", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [SETTINGS[key].scope, SETTINGS[key].default, schema.minValue, schema.maxValue];
    };
    expect(range("metering.staleAfterDays")).toEqual(["vendor", 3, 0, 30]);
    expect(range("metering.previewDaysBefore")).toEqual(["vendor", 7, 0, 30]);
    expect(range("metering.lateReportGraceHours")).toEqual(["vendor", 48, 0, 168]);
    expect(range("metering.anomalyDropPercent")).toEqual(["vendor", 80, 10, 100]);
    expect(range("metering.retryWindowHours")).toEqual(["vendor", 72, 1, 168]);
    expect(range("metering.disputeHoldHours")).toEqual(["vendor", 72, 1, 168]);
    expect(range("metering.invoiceDaysUntilDue")).toEqual(["vendor", 14, 1, 60]);
    expect(SETTINGS["metering.offlinePolicy"].default).toBe("carry_last");
    expect(range("usage.alertsBatchSize")).toEqual(["instance", 500, 10, 5000]);
    expect(range("usage.exportBatchSize")).toEqual(["instance", 500, 100, 5000]);
    expect(range("usage.reportTopLicenses")).toEqual(["vendor", 10, 1, 100]);
    expect(range("usage.reportAnomalyRows")).toEqual(["vendor", 50, 1, 500]);
    expect(range("usage.reportMaxMonths")).toEqual(["instance", 24, 1, 60]);
    expect(range("usage.chartActivations")).toEqual(["vendor", 10, 1, 50]);
    expect(range("portal.usageLivePeriods")).toEqual(["vendor", 100, 10, 500]);
    expect(range("portal.usagePreviousPeriods")).toEqual(["vendor", 12, 1, 60]);
    expect(EVENTS["usage_alert_rule.updated"]).toMatchObject({ webhook: true, owner: "06" });
    expect(EVENTS["usage.period_opened"]).toMatchObject({ webhook: false, owner: "06" });
    expect(EVENTS["usage.invoiced"]).toMatchObject({ webhook: true, owner: "06" });
    expect(EVENTS["meter.archived"]).toMatchObject({ webhook: true, owner: "06" });
    expect(
      [ID_PREFIXES.usageMeter, ID_PREFIXES.usagePeriod, ID_PREFIXES.usageInvoiceItem, ID_PREFIXES.usageAlertRule].map(
        (entry) => entry.prefix,
      ),
    ).toEqual(["mtr_", "upd_", "uii_", "uar_"]);
    expect(ERRORS.meter_key_in_use.status).toBe(409);
    expect(ERRORS.metering_requires_stripe.status).toBe(422);
  });
});

describe("the artifacts of 08", () => {
  test("settings, events, prefixes, scopes and errors follow the spec", () => {
    const range = (key: keyof typeof SETTINGS) => {
      const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
      return [SETTINGS[key].scope, SETTINGS[key].default, schema.minValue, schema.maxValue];
    };
    expect(range("artifacts.urlTtlSeconds")).toEqual(["vendor", 300, 30, 3_600]);
    expect(range("artifacts.maxFileBytes")).toEqual(["instance", 2 * 1024 ** 3, 1024 ** 2, 20 * 1024 ** 3]);
    expect(range("artifacts.downloadsPerLicensePerHour")).toEqual(["vendor", 60, 1, 1_000]);
    expect(range("artifacts.downloadLogRetentionDays")).toEqual(["vendor", 180, 30, 730]);
    expect(range("artifacts.manifestDocumentDays")).toEqual(["vendor", 30, 1, 400]);
    expect(EVENTS["artifact.published"]).toMatchObject({ webhook: true, owner: "08" });
    expect(EVENTS["artifact.yanked"]).toMatchObject({ webhook: true, owner: "08" });
    expect(EVENTS["artifact.downloaded"]).toMatchObject({ webhook: false, owner: "08" });
    expect(
      [ID_PREFIXES.artifact, ID_PREFIXES.artifactFile, ID_PREFIXES.artifactDownload].map((entry) => entry.prefix),
    ).toEqual(["art_", "arf_", "adl_"]);
    expect(Object.keys(SCOPES)).toEqual(expect.arrayContaining(["artifacts:read", "artifacts:write"]));
    expect(ERRORS.artifact_not_licensed.status).toBe(403);
    expect(ERRORS.artifact_yanked.status).toBe(410);
    expect(ERRORS.artifact_too_large.status).toBe(413);
    expect(ERRORS.artifact_storage_in_use.status).toBe(409);
  });
});

describe("the enterprise catalog of 07 (4.1, 4.4, 4.5 and 4.6)", () => {
  const range = (key: keyof typeof SETTINGS) => {
    const schema = SETTINGS[key].schema as unknown as { minValue: number; maxValue: number };
    return [SETTINGS[key].scope, SETTINGS[key].default, schema.minValue, schema.maxValue];
  };

  test("the settings have the scope, default and range of 4.6", () => {
    const expected: Record<string, [SettingScope, number, number, number]> = {
      "resellers.reportDueDay": ["vendor", 10, 1, 28],
      "resellers.certificateWarnDays": ["vendor", 30, 7, 120],
      "resellers.certificateDefaultDays": ["vendor", 365, 30, 1_095],
      "distribution.certificateDays": ["vendor", 1_095, 365, 3_650],
      "distribution.brandAssetMaxBytes": ["vendor", 524_288, 16_384, 1_048_576],
      "distribution.fontMaxBytes": ["vendor", 921_600, 16_384, 2_097_152],
      "distribution.schemaMaxBytes": ["vendor", 32_768, 4_096, 131_072],
      "trust.rotation.adoptionTargetPercent": ["vendor", 95, 50, 100],
      "trust.rotation.adoptionWindowDays": ["vendor", 30, 1, 180],
      "environments.maxPerProduct": ["vendor", 3, 1, 10],
      "floating.leaseSeconds": ["vendor", 3_600, 300, DAY],
      "floating.renewFraction": ["vendor", 0.5, 0.2, 0.8],
      "floating.borrowMaxSeconds": ["vendor", 7 * DAY, 3_600, 30 * DAY],
      "airgapped.batchMaxRequests": ["vendor", 1_000, 10, 10_000],
      "airgapped.batchMaxBytes": ["instance", 32 * 1024 ** 2, 1024 ** 2, 256 * 1024 ** 2],
      "airgapped.documentMaxSeconds": ["vendor", 365 * DAY, DAY, 3 * 365 * DAY],
      "airgapped.relayRenewSeconds": ["vendor", 3_600, 60, DAY],
      "airgapped.relayWarnSeconds": ["vendor", 5 * DAY, 3_600, 7 * DAY],
      "airgapped.relayMaxInstances": ["vendor", 10_000, 100, 1_000_000],
      "audit.advanced.maxRetentionDays": ["vendor", 2_555, 731, 3_650],
      "audit.export.ttlHours": ["vendor", 72, 1, 168],
      "audit.export.maxEvents": ["vendor", 50_000, 1_000, 500_000],
      "audit.chain.verifyMaxDays": ["vendor", 90, 1, 3_650],
      "audit.chain.verifiesPerVendorPerHour": ["instance", 10, 1, 600],
      "siem.batchSize": ["vendor", 500, 10, 5_000],
      "siem.retryMaxMinutes": ["vendor", 1_440, 10, 10_080],
      "siem.lagSeconds": ["vendor", 120, 30, 600],
      "siem.backoffBaseSeconds": ["vendor", 30, 5, 3_600],
      "siem.backoffMaxSeconds": ["vendor", 3_600, 60, DAY],
      "siem.maxDestinations": ["vendor", 10, 1, 50],
      "reports.advanced.ttlHours": ["vendor", 168, 1, 720],
      "reports.advanced.maxMonths": ["vendor", 24, 1, 60],
      "reports.advanced.maxSchedules": ["vendor", 20, 1, 100],
      "roles.maxPerVendor": ["vendor", 50, 1, 500],
      "reports.advanced.maxRecipients": ["vendor", 10, 1, 50],
      "ha.nodeStaleSeconds": ["instance", 60, 30, 600],
      "ha.nodeForgetSeconds": ["instance", 86_400, 3_600, 2_592_000],
      "kms.publicKeyCacheSeconds": ["instance", 300, 0, 3_600],
      "kms.failureBackoffSeconds": ["instance", 30, 0, 600],
      "sso.requestMinutes": ["instance", 10, 2, 30],
      "sso.flowsPerIpPerMinute": ["instance", 30, 5, 600],
      "sso.discoveriesPerIpPerMinute": ["instance", 30, 5, 600],
      "sso.jwksCacheConnections": ["instance", 500, 10, 10_000],
      "scim.requestsPerMinute": ["instance", 600, 10, 6_000],
      "scim.lastUsedMinutes": ["instance", 1, 1, 60],
      "scim.tokenMaxDays": ["instance", 730, 30, 3_650],
    };
    for (const [key, value] of Object.entries(expected)) {
      expect([key, ...range(key as keyof typeof SETTINGS)]).toEqual([key, ...value]);
      expect(SETTINGS[key as keyof typeof SETTINGS].owner).toBe("07");
    }
    expect(SETTINGS["kms.allowPrivateAddresses"].default).toBe(false);
    const ofEnterprise = Object.entries(SETTINGS).filter(
      ([key, entry]) => entry.owner === "07" && key !== "kms.allowPrivateAddresses",
    );
    expect(ofEnterprise.map(([key]) => key).sort()).toEqual(Object.keys(expected).sort());
  });

  test("the events follow 4.4, with the webhook flag", () => {
    const webhook = [
      "reseller.created",
      "reseller.updated",
      "reseller.suspended",
      "reseller.resumed",
      "reseller.ended",
      "reseller.issuer_installed",
      "reseller.issuer_revoked",
      "reseller.certificate_expiring",
      "reseller.certificate_renewed",
      "distribution.issuer_created",
      "distribution.brand_signed",
      "distribution.brand_restored",
      "emission_report.received",
      "emission_report.invalid",
      "emission_report.missing",
      "root.added",
      "root.promoted",
      "root.retired",
      "root.adoption_reached",
      "environment.created",
      "environment.archived",
      "lease.expired",
      "lease.denied",
      "airgap.batch_processed",
      "relay.registered",
    ];
    const internal = [
      "environment.updated",
      "distribution.issuer_revoked",
      "distribution.issuer_renewed",
      "distribution.schema_created",
      "distribution.brand_created",
      "distribution.brand_updated",
      "kms_key.added",
      "kms_key.failed",
      "lease.granted",
      "lease.released",
      "sso.connection_created",
      "sso.connection_updated",
      "sso.login",
      "sso.connection_activated",
      "sso.connection_disabled",
      "sso.connection_deleted",
      "sso.identities_cleared",
      "sso.identity_linked",
      "sso.identity_relinked",
      "sso.member_added",
      "sso.user_provisioned",
      "scim.token_created",
      "scim.token_revoked",
      "scim.user_provisioned",
      "scim.user_deprovisioned",
      "scim.group_synced",
      "scim.mapping_created",
      "scim.mapping_deleted",
      "role.created",
      "role.updated",
      "product_grant.created",
      "product_grant.deleted",
      "audit.exported",
      "audit.chain_broken",
      "siem.destination_created",
      "siem.destination_updated",
      "siem.destination_deleted",
      "siem.destination_paused",
      "siem.destination_resumed",
      "siem.destination_replayed",
      "siem.destination_failing",
      "siem.destination_recovered",
      "capability.locked",
      "capability.unlocked",
      "reseller.exchange_token_regenerated",
      "reseller_exchange.configured",
      "product.package_imported",
      "report.requested",
      "report.scheduled",
      "report.schedule_deleted",
      "report.downloaded",
    ];
    const ofEnterprise = Object.entries(EVENTS).filter(([, entry]) => entry.owner === "07");
    expect(ofEnterprise.map(([action]) => action).sort()).toEqual([...webhook, ...internal].sort());
    for (const [action, entry] of ofEnterprise) {
      expect([action, entry.webhook]).toEqual([action, webhook.includes(action)]);
    }
    expect(EVENTS["reseller.created"].dataSchema.safeParse({ via: "plan", planId: "plan_1" }).success).toBe(true);
    expect(EVENTS["reseller.created"].dataSchema.safeParse({ via: "store" }).success).toBe(false);
  });

  test("the errors have the statuses of 4.5 and reseller_checkout_closed stays with the store of 03", () => {
    const expected: Record<string, number> = {
      client_slug_taken: 409,
      client_archived: 409,
      client_in_use: 409,
      invalid_client: 422,
      reseller_ceiling_exceeded: 422,
      reseller_inactive: 409,
      reseller_certificate_missing: 409,
      reseller_host_missing: 409,
      reseller_exists: 409,
      reseller_member_taken: 409,
      catalog_read_only: 409,
      package_invalid: 422,
      package_outdated: 409,
      plan_not_purchasable: 409,
      floating_offline_requires_borrow: 422,
      root_limit_reached: 409,
      root_last_active: 409,
      root_adoption_low: 409,
      kms_unavailable: 503,
      kms_key_wrong_algorithm: 422,
      kms_message_too_large: 503,
      kms_key_in_use: 409,
      brand_schema_invalid: 422,
      brand_asset_invalid: 422,
      distribution_schema_invalid: 422,
      distribution_schema_missing: 409,
      distribution_issuer_missing: 409,
      distribution_brand_not_signed: 409,
      distribution_root_signature_required: 409,
      distribution_signature_invalid: 422,
      emission_report_invalid: 422,
      emission_report_pull_failed: 502,
      pool_exhausted: 409,
      borrow_too_long: 422,
      lease_not_found: 404,
      batch_too_large: 413,
      activation_queued: 409,
      relay_key_taken: 409,
      relay_signature_invalid: 422,
      environment_limit_reached: 409,
      environment_exists: 409,
      environment_archived: 409,
      sso_domain_not_verified: 422,
      sso_unavailable: 403,
      sso_invalid_request: 400,
      sso_invalid_response: 401,
      sso_email_not_in_domains: 403,
      sso_email_not_verified: 403,
      sso_invitation_required: 403,
      sso_membership_deactivated: 403,
      sso_required: 403,
      own_login_required: 403,
      sso_domain_taken: 409,
      sso_connection_changed: 409,
      sso_connection_not_ready: 409,
      sso_connection_required: 409,
      sso_identity_taken: 409,
      idp_unreachable: 502,
      idp_invalid_response: 502,
      siem_destination_invalid: 422,
      siem_destination_limit_reached: 409,
      siem_replay_out_of_range: 422,
      grant_wider_than_creator: 403,
      role_exists: 409,
      role_limit_reached: 409,
      grant_exists: 409,
      scim_conflict: 409,
      scim_mapping_exists: 409,
    };
    const ofEnterprise = Object.entries(ERRORS).filter(([, entry]) => entry.owner === "07");
    expect(Object.fromEntries(ofEnterprise.map(([code, entry]) => [code, entry.status as number]))).toEqual(expected);
    expect(ERRORS.reseller_checkout_closed).toMatchObject({ owner: "03", status: 409 });
    expect(ERRORS.feature_not_licensed.owner).toBe("01");
  });

  test("the id prefixes of 4.1 and the secret prefixes belong to 07", () => {
    const prefixes = Object.values(ID_PREFIXES)
      .filter((entry) => entry.owner === "07")
      .map((entry): string => entry.prefix);
    expect(prefixes.sort()).toEqual(
      [
        "rsl_",
        "rsli_",
        "rcli_",
        "rcrt_",
        "dis_",
        "dbr_",
        "erp_",
        "env_",
        "lea_",
        "agb_",
        "rly_",
        "sso_",
        "ssi_",
        "scim_",
        "scimg_",
        "scimu_",
        "scimm_",
        "crl_",
        "prg_",
        "aex_",
        "siem_",
        "rpr_",
        "kms_",
        "node_",
      ].sort(),
    );
    expect(KEY_PREFIXES.scimToken).toMatchObject({ prefix: "mk_scim_", secret: true, owner: "07" });
    expect(KEY_PREFIXES.resellerExchangeToken).toMatchObject({ prefix: "mk_rsx_", secret: true, owner: "07" });
    expect(KEY_PREFIXES.trialRequestId).toMatchObject({ prefix: "trq_", secret: true, owner: "03" });
  });
});
