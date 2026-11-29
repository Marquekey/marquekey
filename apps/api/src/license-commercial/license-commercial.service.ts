import type { Db, Tx } from "@marquekey/db";
import { type CommercialAddons, type LicenseChannel, licenseCommercial } from "@marquekey/db/license-commercial";
import { providerSubscriptions } from "@marquekey/db/providers";
import { supportLevels } from "@marquekey/db/store-pricing";
import type { Interval } from "@marquekey/db/store-settings";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import { type StoreScope, storeConfig } from "../prices/prices.scope.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../subscriptions/subscriptions.service.ts";

export type LicenseCommercialRow = typeof licenseCommercial.$inferSelect;

export interface CommercialLicense {
  vendorId: string;
  productId: string;
  mode: string;
  id: string;
}

export interface CommercialTerms {
  channel: LicenseChannel;
  providerId: string | null;
  supportLevel: string;
  priceAmount: number | null;
  currency: string;
  interval: Interval | null;
  supportAmount: number;
  addons: CommercialAddons;
  storePlanId: string | null;
}

export interface CommercialInput {
  supportLevel?: string | undefined;
  priceAmount?: number | null | undefined;
  currency?: string | undefined;
  interval?: Interval | null | undefined;
  supportAmount?: number | undefined;
  addons?: { limit?: Record<string, number> | undefined } | undefined;
}

const FALLBACK_SUPPORT_LEVEL = "community";

function whereLicense(license: CommercialLicense) {
  return and(
    eq(licenseCommercial.vendorId, license.vendorId),
    eq(licenseCommercial.productId, license.productId),
    eq(licenseCommercial.mode, license.mode),
    eq(licenseCommercial.licenseId, license.id),
  );
}

function sortedUnits(units: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(units).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function addonLimitsOf(row: Pick<LicenseCommercialRow, "addons"> | undefined): Record<string, number> {
  return row?.addons.limit ?? {};
}

export function withAddonLimits(
  limits: Readonly<Record<string, number>>,
  units: Readonly<Record<string, number>>,
): Record<string, number> {
  const total: Record<string, number> = { ...limits };
  for (const [key, extra] of Object.entries(units)) {
    const base = total[key];
    if (base !== undefined) {
      total[key] = Math.min(base + extra, Number.MAX_SAFE_INTEGER);
    }
  }
  return total;
}

async function supportLevelFor(tx: Db | Tx, scope: StoreScope, wanted: string | undefined): Promise<string> {
  const [level] = await tx
    .select({ key: supportLevels.key })
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
        isNull(supportLevels.archivedAt),
        wanted === undefined ? undefined : eq(supportLevels.key, wanted),
      ),
    )
    .orderBy(asc(supportLevels.rank), asc(supportLevels.key))
    .limit(1);
  if (level) {
    return level.key;
  }
  if (wanted !== undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("supportLevel: no such support level"),
      {},
      { setting: "supportLevel" },
    );
  }
  return FALLBACK_SUPPORT_LEVEL;
}

export function baseSupportLevel(tx: Db | Tx, scope: StoreScope): Promise<string> {
  return supportLevelFor(tx, scope, undefined);
}

export async function commercialTermsFor(
  tx: Tx,
  scope: StoreScope,
  base: Pick<CommercialTerms, "channel"> & Partial<Pick<CommercialTerms, "providerId" | "storePlanId">>,
  input: CommercialInput = {},
  kept: CommercialAddons = {},
): Promise<CommercialTerms> {
  return {
    channel: base.channel,
    providerId: base.providerId ?? null,
    supportLevel: await supportLevelFor(tx, scope, input.supportLevel),
    priceAmount: input.priceAmount ?? null,
    currency: input.currency ?? (await storeConfig(tx, scope)).currency,
    interval: input.interval ?? null,
    supportAmount: input.supportAmount ?? 0,
    addons: { ...kept, limit: sortedUnits(input.addons?.limit ?? {}) },
    storePlanId: base.storePlanId ?? null,
  };
}

function columnsOf(terms: CommercialTerms) {
  return {
    channel: terms.channel,
    providerId: terms.providerId,
    supportLevelKey: terms.supportLevel,
    priceAmount: terms.priceAmount,
    currency: terms.currency,
    interval: terms.interval,
    supportAmount: terms.supportAmount,
    addons: terms.addons,
    storePlanId: terms.storePlanId,
  };
}

export async function insertLicenseCommercial(tx: Tx, license: CommercialLicense, terms: CommercialTerms, at: Date) {
  const [row] = await tx
    .insert(licenseCommercial)
    .values({
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      licenseId: license.id,
      ...columnsOf(terms),
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  return row as LicenseCommercialRow;
}

export async function licenseCommercialOf(
  db: Db | Tx,
  license: CommercialLicense,
  lock?: "update",
): Promise<LicenseCommercialRow> {
  const query = db.select().from(licenseCommercial).where(whereLicense(license));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  return row;
}

export function commercialTermsOf(row: LicenseCommercialRow): CommercialTerms {
  return {
    channel: row.channel,
    providerId: row.providerId,
    supportLevel: row.supportLevelKey,
    priceAmount: row.priceAmount,
    currency: row.currency,
    interval: row.interval,
    supportAmount: row.supportAmount,
    addons: { ...row.addons, limit: addonLimitsOf(row) },
    storePlanId: row.storePlanId,
  };
}

function sameTerms(row: LicenseCommercialRow, terms: CommercialTerms): boolean {
  const current = columnsOf({
    channel: row.channel,
    providerId: row.providerId,
    supportLevel: row.supportLevelKey,
    priceAmount: row.priceAmount,
    currency: row.currency,
    interval: row.interval,
    supportAmount: row.supportAmount,
    addons: { ...row.addons, limit: sortedUnits(addonLimitsOf(row)) },
    storePlanId: row.storePlanId,
  });
  return JSON.stringify(current) === JSON.stringify(columnsOf(terms));
}

export async function replaceLicenseCommercial(
  tx: Tx,
  current: LicenseCommercialRow,
  terms: CommercialTerms,
  at: Date,
): Promise<{ row: LicenseCommercialRow; changed: boolean }> {
  if (sameTerms(current, terms)) {
    return { row: current, changed: false };
  }
  const [row] = await tx
    .update(licenseCommercial)
    .set({ ...columnsOf(terms), updatedAt: at })
    .where(
      whereLicense({
        vendorId: current.vendorId,
        productId: current.productId,
        mode: current.mode,
        id: current.licenseId,
      }),
    )
    .returning();
  return { row: row as LicenseCommercialRow, changed: true };
}

function liveOf(license: CommercialLicense) {
  return and(
    eq(subscriptions.vendorId, license.vendorId),
    eq(subscriptions.productId, license.productId),
    eq(subscriptions.mode, license.mode),
    eq(subscriptions.licenseId, license.id),
    inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
  );
}

export async function hasLiveSubscription(db: Db | Tx, license: CommercialLicense): Promise<boolean> {
  const [stripe] = await db.select({ id: subscriptions.id }).from(subscriptions).where(liveOf(license)).limit(1);
  if (stripe) {
    return true;
  }
  const [provider] = await db
    .select({ id: providerSubscriptions.id })
    .from(providerSubscriptions)
    .where(
      and(
        eq(providerSubscriptions.vendorId, license.vendorId),
        eq(providerSubscriptions.productId, license.productId),
        eq(providerSubscriptions.mode, license.mode),
        eq(providerSubscriptions.licenseId, license.id),
        ne(providerSubscriptions.status, "canceled"),
      ),
    )
    .limit(1);
  return provider !== undefined;
}

export async function liveSubscriptionsOfLicense(db: Db | Tx, license: CommercialLicense) {
  return db.select().from(subscriptions).where(liveOf(license)).orderBy(asc(subscriptions.id));
}

export function commercialView(row: LicenseCommercialRow) {
  return {
    licenseId: row.licenseId,
    channel: row.channel,
    providerId: row.providerId,
    supportLevel: row.supportLevelKey,
    priceAmount: row.priceAmount,
    currency: row.currency,
    interval: row.interval,
    supportAmount: row.supportAmount,
    addons: {
      limit: addonLimitsOf(row),
      ...(row.addons.instances === undefined ? {} : { instances: row.addons.instances }),
    },
    storePlanId: row.storePlanId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
