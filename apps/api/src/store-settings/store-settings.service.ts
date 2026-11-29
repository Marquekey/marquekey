import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { brands } from "@marquekey/db/brands";
import { chatIntegrations } from "@marquekey/db/chat-integrations";
import { plans } from "@marquekey/db/plans";
import { products, type SaleMode } from "@marquekey/db/products";
import { paymentProviders, providerMappings } from "@marquekey/db/providers";
import { storeSettings } from "@marquekey/db/store-settings";
import { webhooks } from "@marquekey/db/webhooks";
import { defineMessage } from "@marquekey/i18n";
import { SETTINGS } from "@marquekey/platform/settings";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import {
  type Actor,
  actorOf,
  type BaseDeps,
  type Principal,
  scopeOf,
  type TenantScope,
  type Tx,
} from "../infra/context.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { ownedProduct, productStripeConnection } from "../infra/products.ts";
import { vendorSetting } from "../infra/settings.ts";
import { assertIntervalsNotInUse } from "../prices/prices.intervals.ts";
import { hasQuotablePlan } from "../prices/prices.quotable.ts";
import { assertCalculatorSum, assertCurrencyChangeable } from "../prices/prices.service.ts";
import { seedSupportLevels } from "../support-levels/support-levels.service.ts";
import type { StoreSettingsInput } from "./store-settings.schemas.ts";

type SettingsRow = typeof storeSettings.$inferSelect;

export const SWITCHES = [
  "storeEnabled",
  "checkoutEnabled",
  "trialsEnabled",
  "portalEnabled",
  "portalOfflineEnabled",
  "portalDownloadsEnabled",
  "contactSalesEnabled",
  "paymentLinksEnabled",
] as const;
type Switch = (typeof SWITCHES)[number];

export const MISSING = [
  "published_plan",
  "stripe_connection",
  "trial_plan",
  "portal",
  "contact_destination",
  "went_live",
  "stripe_emails_confirmation",
  "external_payment_source",
] as const;
export type Missing = (typeof MISSING)[number];

const LIVE_GATED: readonly Switch[] = ["checkoutEnabled", "paymentLinksEnabled", "trialsEnabled"];
const LIVE_ITEMS: readonly Missing[] = ["went_live", "stripe_connection", "stripe_emails_confirmation"];
const STRIPE_SWITCHES: readonly Switch[] = ["checkoutEnabled", "paymentLinksEnabled"];
const SALES_CONTACT_EVENT = "sales.contact_requested";

const PRESETS: Record<SaleMode, { on: readonly Switch[]; off: readonly Switch[] }> = {
  sales_led: {
    on: ["portalEnabled", "paymentLinksEnabled", "contactSalesEnabled"],
    off: ["storeEnabled", "checkoutEnabled", "trialsEnabled"],
  },
  self_service: { on: ["storeEnabled", "checkoutEnabled", "trialsEnabled", "portalEnabled"], off: [] },
  hybrid: {
    on: ["storeEnabled", "checkoutEnabled", "trialsEnabled", "portalEnabled", "contactSalesEnabled"],
    off: [],
  },
};

type Scope = TenantScope;

const RANGED_FIELDS = [
  ["instancesMax", "store.maxSubscriptionInstances"],
  ["renewalMarginDays", "store.renewalMarginDays"],
  ["dunningSuspendAfterDays", "dunning.suspendAfterDays"],
] as const;

const INVALID_VALUE = defineMessage("{name}: the value is outside the range of the setting");
const TOO_MANY_EMAILS = defineMessage("contactSales.emails: at most {limit} addresses");
const MISSING_REQUIREMENTS = defineMessage("A switch needs something that is not set up yet");
const EXTERNAL_SOURCE_ACTIVE = defineMessage("an external payment source sells this product in this mode");
const LIVE_PENDING = defineMessage("Live mode is not ready for these switches");

function scopeFor(principal: Principal, productId: string): Scope {
  return scopeOf({ vendorId: principal.vendorId, productId, mode: principal.mode });
}

function emailsOf(row: Pick<SettingsRow, "contactSales">): string[] {
  const emails = row.contactSales.emails;
  return Array.isArray(emails) ? emails.filter((email): email is string => typeof email === "string") : [];
}

export function chatIdsOf(row: Pick<SettingsRow, "contactSales">): string[] {
  const ids = row.contactSales.chatIntegrationIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

function trialDaysOf(row: Pick<SettingsRow, "trial">): number | null {
  return typeof row.trial.days === "number" ? row.trial.days : null;
}

function settingsView(row: SettingsRow, saleMode: SaleMode) {
  return {
    productId: row.productId,
    mode: row.mode as LiveOrTest,
    saleMode,
    storeEnabled: row.storeEnabled,
    checkoutEnabled: row.checkoutEnabled,
    trialsEnabled: row.trialsEnabled,
    portalEnabled: row.portalEnabled,
    portalOfflineEnabled: row.portalOfflineEnabled,
    portalDownloadsEnabled: row.portalDownloadsEnabled,
    contactSalesEnabled: row.contactSalesEnabled,
    paymentLinksEnabled: row.paymentLinksEnabled,
    pricingModels: row.pricingModels,
    currency: row.currency,
    intervals: row.intervals,
    allFeaturesMonthly: row.allFeaturesMonthly,
    instancesMax: row.instancesMax,
    renewalMarginDays: row.renewalMarginDays,
    dunningSuspendAfterDays: row.dunningSuspendAfterDays,
    contactSales: { emails: emailsOf(row), chatIntegrationIds: chatIdsOf(row) },
    trial: { days: trialDaysOf(row) },
    deepLinkScheme: row.deepLinkScheme,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensureStoreSettings(
  tx: Tx,
  vendorId: string,
  productId: string,
  modes: readonly string[],
  now: Date,
) {
  const created = await tx
    .insert(storeSettings)
    .values(modes.map((mode) => ({ vendorId, productId, mode })))
    .onConflictDoNothing()
    .returning({ mode: storeSettings.mode });
  for (const { mode } of created) {
    await seedSupportLevels(tx, { vendorId, productId, mode }, now);
  }
}

async function lockedRow(tx: Tx, scope: Scope, now: Date): Promise<SettingsRow> {
  await ensureStoreSettings(tx, scope.vendorId, scope.productId, [scope.mode], now);
  const [row] = await tx
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    )
    .for("update");
  if (!row) {
    throw notFound("product");
  }
  return row;
}

export async function liveSettingsOf(db: BaseDeps["db"], vendorId: string, productId: string) {
  const [row] = await db
    .select()
    .from(storeSettings)
    .where(
      and(eq(storeSettings.vendorId, vendorId), eq(storeSettings.productId, productId), eq(storeSettings.mode, "live")),
    );
  return row ?? null;
}

export async function getStoreSettings(deps: BaseDeps, principal: Principal, productId: string) {
  const product = await ownedProduct(deps.db, principal, productId);
  const [row] = await deps.db
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, principal.vendorId),
        eq(storeSettings.productId, productId),
        eq(storeSettings.mode, principal.mode),
      ),
    );
  if (!row) {
    throw notFound("product");
  }
  const view = settingsView(row, product.saleMode);
  return principal.resellerId === null ? view : { ...view, contactSales: { emails: [], chatIntegrationIds: [] } };
}

async function stripeState(tx: Tx, scope: Scope) {
  const row = await productStripeConnection(tx, scope);
  return { wentLive: row?.wentLiveAt != null, stripeActive: row?.connection?.status === "active" };
}

async function hasTrialPlan(tx: Tx, scope: Scope): Promise<boolean> {
  const [row] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        eq(plans.termDefault, "trial"),
        isNull(plans.archivedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function hasContactDestination(tx: Tx, scope: Scope, next: SettingsRow): Promise<boolean> {
  if (emailsOf(next).length > 0) {
    return true;
  }
  const chatIds = chatIdsOf(next);
  if (chatIds.length > 0) {
    const [chat] = await tx
      .select({ id: chatIntegrations.id })
      .from(chatIntegrations)
      .where(
        and(
          eq(chatIntegrations.vendorId, scope.vendorId),
          eq(chatIntegrations.mode, scope.mode),
          eq(chatIntegrations.isEnabled, true),
          inArray(chatIntegrations.id, chatIds),
        ),
      )
      .limit(1);
    if (chat) {
      return true;
    }
  }
  const [brand] = await tx
    .select({ id: brands.id })
    .from(brands)
    .where(
      and(
        eq(brands.vendorId, scope.vendorId),
        eq(brands.isDefault, true),
        isNull(brands.resellerId),
        sql`${brands.supportEmail} is not null`,
      ),
    )
    .limit(1);
  if (brand) {
    return true;
  }
  const [hook] = await tx
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(
      and(
        eq(webhooks.vendorId, scope.vendorId),
        eq(webhooks.mode, scope.mode),
        eq(webhooks.active, true),
        isNull(webhooks.resellerId),
        sql`${SALES_CONTACT_EVENT} = any(${webhooks.events})`,
        sql`(${webhooks.productIds} is null or ${scope.productId} = any(${webhooks.productIds}))`,
      ),
    )
    .limit(1);
  return hook !== undefined;
}

async function externalSourceBlocks(tx: Tx, scope: Scope, turnedOn: readonly Switch[]): Promise<boolean> {
  if (!turnedOn.includes("checkoutEnabled")) {
    return false;
  }
  const [found] = await tx
    .select({ id: providerMappings.id })
    .from(providerMappings)
    .innerJoin(
      paymentProviders,
      and(
        eq(paymentProviders.vendorId, providerMappings.vendorId),
        eq(paymentProviders.mode, providerMappings.mode),
        eq(paymentProviders.id, providerMappings.providerId),
      ),
    )
    .where(
      and(
        eq(providerMappings.vendorId, scope.vendorId),
        eq(providerMappings.productId, scope.productId),
        eq(providerMappings.mode, scope.mode),
        eq(providerMappings.enabled, true),
        eq(paymentProviders.status, "active"),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function missingOf(
  tx: Tx,
  scope: Scope,
  next: SettingsRow,
  changed: Switch,
  confirmStripeEmails: boolean,
): Promise<Missing[]> {
  const missing: Missing[] = [];
  const needsStripe = STRIPE_SWITCHES.includes(changed) || (changed === "storeEnabled" && next.checkoutEnabled);
  const state = needsStripe || LIVE_GATED.includes(changed) ? await stripeState(tx, scope) : null;
  if (needsStripe && !state?.stripeActive) {
    missing.push("stripe_connection");
  }
  if (scope.mode === "live" && LIVE_GATED.includes(changed) && !state?.wentLive) {
    missing.push("went_live");
  }
  if (scope.mode === "live" && STRIPE_SWITCHES.includes(changed) && !confirmStripeEmails) {
    missing.push("stripe_emails_confirmation");
  }
  if (changed === "storeEnabled" && !(await hasQuotablePlan(tx, scope, next))) {
    missing.push("published_plan");
  }
  if (changed === "trialsEnabled" && !(await hasTrialPlan(tx, scope))) {
    missing.push("trial_plan");
  }
  if (changed === "portalOfflineEnabled" && !next.portalEnabled) {
    missing.push("portal");
  }
  if (changed === "contactSalesEnabled" && !(await hasContactDestination(tx, scope, next))) {
    missing.push("contact_destination");
  }
  return missing;
}

export function validatedStoreSettings(input: StoreSettingsInput, limit: number) {
  const changes: Partial<typeof storeSettings.$inferInsert> = {};
  for (const name of SWITCHES) {
    if (input[name] !== undefined) {
      changes[name] = input[name];
    }
  }
  if (input.contactSales !== undefined) {
    if (input.contactSales.emails.length > limit) {
      throw new AppError("invalid_request", TOO_MANY_EMAILS, { limit }, { setting: "contactSales.emails" });
    }
    changes.contactSales = {
      emails: [...new Set(input.contactSales.emails.map((email) => email.toLowerCase()))],
      chatIntegrationIds: [...new Set(input.contactSales.chatIntegrationIds)],
    };
  }
  if (input.trial !== undefined) {
    const days = input.trial.days;
    if (days !== null && !SETTINGS["trials.defaultDays"].schema.safeParse(days).success) {
      throw new AppError("invalid_request", INVALID_VALUE, { name: "trial.days" }, { setting: "trial.days" });
    }
    changes.trial = days === null ? {} : { days };
  }
  for (const [field, key] of RANGED_FIELDS) {
    const value = input[field];
    if (value === undefined) {
      continue;
    }
    if (value !== null && !SETTINGS[key].schema.safeParse(value).success) {
      throw new AppError("invalid_request", INVALID_VALUE, { name: field }, { setting: field });
    }
    changes[field] = value;
  }
  if (input.currency !== undefined) {
    changes.currency = input.currency;
  }
  if (input.pricingModels !== undefined) {
    changes.pricingModels = [...new Set(input.pricingModels)];
  }
  if (input.intervals !== undefined) {
    changes.intervals = input.intervals;
  }
  if (input.allFeaturesMonthly !== undefined) {
    changes.allFeaturesMonthly = input.allFeaturesMonthly;
  }
  if (input.deepLinkScheme !== undefined) {
    changes.deepLinkScheme = input.deepLinkScheme;
  }
  return changes;
}

function changedFields(current: SettingsRow, changes: Partial<typeof storeSettings.$inferInsert>) {
  const entries = Object.entries(changes).filter(
    ([field, value]) => JSON.stringify(current[field as keyof SettingsRow]) !== JSON.stringify(value),
  );
  return Object.fromEntries(entries);
}

async function persist(
  deps: BaseDeps,
  tx: Tx,
  scope: Scope,
  principal: Principal,
  changes: Record<string, unknown>,
  action: "store.settings_updated" | "store.sale_mode_changed",
  data: Record<string, unknown>,
) {
  const now = deps.now();
  const [row] = await tx
    .update(storeSettings)
    .set({ ...changes, updatedAt: now })
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    )
    .returning();
  if (!row) {
    throw notFound("product");
  }
  await recordEvent(tx, actorOf(principal), {
    action,
    vendorId: scope.vendorId,
    productId: scope.productId,
    mode: scope.mode,
    resellerId: principal.resellerId,
    at: now,
    data: { productId: scope.productId, ...data },
  });
  return row;
}

async function assertChatIntegrations(tx: Tx, scope: Scope, contactSales: Record<string, unknown> | undefined) {
  const ids = contactSales === undefined ? [] : chatIdsOf({ contactSales });
  if (ids.length === 0) {
    return;
  }
  const found = await tx
    .select({ id: chatIntegrations.id })
    .from(chatIntegrations)
    .where(
      and(
        eq(chatIntegrations.vendorId, scope.vendorId),
        eq(chatIntegrations.mode, scope.mode),
        inArray(chatIntegrations.id, ids),
      ),
    );
  if (found.length !== ids.length) {
    throw new AppError("not_found", defineMessage("chat integration not found"));
  }
}

export async function updateStoreSettings(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  input: StoreSettingsInput,
) {
  const limit = await vendorSetting(deps.db, principal.vendorId, "store.contactSalesMaxEmails");
  const proposed = validatedStoreSettings(input, limit);
  return deps.db.transaction(async (tx) => {
    const product = await ownedProduct(tx, principal, productId);
    const scope = scopeFor(principal, productId);
    const current = await lockedRow(tx, scope, deps.now());
    await assertChatIntegrations(tx, scope, proposed.contactSales);
    const changes = changedFields(current, proposed);
    if (Object.keys(changes).length === 0) {
      return settingsView(current, product.saleMode);
    }
    const next = { ...current, ...changes } as SettingsRow;
    if (changes.intervals !== undefined) {
      await assertIntervalsNotInUse(tx, scope, next.intervals);
    }
    if (changes.currency !== undefined) {
      await assertCurrencyChangeable(tx, scope);
    }
    if (changes.pricingModels !== undefined || changes.allFeaturesMonthly !== undefined) {
      await assertCalculatorSum(tx, scope, next);
    }
    const turnedOn = SWITCHES.filter((name) => next[name] && !current[name]);
    if (await externalSourceBlocks(tx, scope, turnedOn)) {
      throw new AppError("provider_checkout_active", EXTERNAL_SOURCE_ACTIVE);
    }
    const failures: { switch: Switch; missing: Missing[] }[] = [];
    for (const name of turnedOn) {
      const missing = await missingOf(tx, scope, next, name, input.confirmStripeEmails === true);
      if (missing.length > 0) {
        failures.push({ switch: name, missing });
      }
    }
    const isPricingChanged = changes.pricingModels !== undefined || changes.allFeaturesMonthly !== undefined;
    if (current.storeEnabled && next.storeEnabled && isPricingChanged && !(await hasQuotablePlan(tx, scope, next))) {
      failures.push({ switch: "storeEnabled", missing: ["published_plan"] });
    }
    const live = failures.filter((failure) => failure.missing.some((item) => LIVE_ITEMS.includes(item)));
    if (scope.mode === "live" && live.length > 0) {
      throw new AppError("live_not_ready", LIVE_PENDING, {}, { items: live });
    }
    if (failures.length > 0) {
      throw new AppError("store_not_configured", MISSING_REQUIREMENTS, {}, { items: failures });
    }
    const row = await persist(deps, tx, scope, principal, changes, "store.settings_updated", { changes });
    return settingsView(row, product.saleMode);
  });
}

export async function applySaleMode(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  saleMode: SaleMode,
  confirmStripeEmails: boolean,
) {
  return deps.db.transaction(async (tx) => {
    const product = await ownedProduct(tx, principal, productId, "update");
    const scope = scopeFor(principal, productId);
    const current = await lockedRow(tx, scope, deps.now());
    const preset = PRESETS[saleMode];
    const changes: Record<string, boolean> = {};
    for (const name of preset.off) {
      if (current[name]) {
        changes[name] = false;
      }
    }
    const next = { ...current, ...changes } as SettingsRow;
    const skipped: { switch: Switch; missing: Missing[] }[] = [];
    for (const name of preset.on) {
      if (current[name]) {
        continue;
      }
      if (await externalSourceBlocks(tx, scope, [name])) {
        skipped.push({ switch: name, missing: ["external_payment_source"] });
        continue;
      }
      const candidate = { ...next, [name]: true } as SettingsRow;
      const missing = await missingOf(tx, scope, candidate, name, confirmStripeEmails);
      if (missing.length === 0) {
        changes[name] = true;
        Object.assign(next, { [name]: true });
      } else {
        skipped.push({ switch: name, missing });
      }
    }
    const row = await persist(deps, tx, scope, principal, changes, "store.sale_mode_changed", {
      saleMode,
      previousSaleMode: product.saleMode,
      changes,
      skipped,
    });
    await tx
      .update(products)
      .set({ saleMode, updatedAt: deps.now() })
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.id, productId)));
    return { settings: settingsView(row, saleMode), skipped };
  });
}

export async function turnOffStripeSwitches(
  tx: Tx,
  actor: Actor,
  target: { vendorId: string; mode: LiveOrTest; productIds: readonly string[]; at: Date },
) {
  if (target.productIds.length === 0) {
    return [];
  }
  const rows = await tx
    .update(storeSettings)
    .set({ checkoutEnabled: false, paymentLinksEnabled: false, updatedAt: target.at })
    .where(
      and(
        eq(storeSettings.vendorId, target.vendorId),
        eq(storeSettings.mode, target.mode),
        inArray(storeSettings.productId, [...target.productIds]),
        or(eq(storeSettings.checkoutEnabled, true), eq(storeSettings.paymentLinksEnabled, true)),
      ),
    )
    .returning({ productId: storeSettings.productId });
  for (const { productId } of rows) {
    await recordEvent(tx, actor, {
      action: "store.settings_updated",
      vendorId: target.vendorId,
      productId,
      mode: target.mode,
      at: target.at,
      data: { productId, changes: { checkoutEnabled: false, paymentLinksEnabled: false }, reason: "stripe_lost" },
    });
  }
  return rows.map((row) => row.productId);
}
