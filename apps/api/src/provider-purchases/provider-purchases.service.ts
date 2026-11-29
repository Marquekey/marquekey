import { createHmac } from "node:crypto";
import type { Tx } from "@marquekey/db";
import { orders } from "@marquekey/db/orders";
import { type ProviderKind, paymentProviders, providerMappings, providerSubscriptions } from "@marquekey/db/providers";
import type { Interval } from "@marquekey/db/store-settings";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { timingSafeEqual } from "../infra/encoding.ts";
import type { StoreScope } from "../prices/prices.scope.ts";

const TOKEN_LABEL = "marquekey:provider-purchase:v1";
const PURCHASE_TOKEN_PARAMS: Record<ProviderKind, string> = {
  paddle: "mk",
  lemonsqueezy: "checkout[custom][mk]",
  polar: "reference_id",
};

export interface BuyOption {
  mappingId: string;
  providerId: string;
  interval: Interval | null;
  perpetual: boolean;
  instances: number;
}

function purchaseKey(config: Pick<BaseDeps["config"], "MARQUEKEY_KEK">) {
  return createHmac("sha256", Buffer.from(config.MARQUEKEY_KEK, "base64")).update(TOKEN_LABEL).digest();
}

function signOrder(config: Pick<BaseDeps["config"], "MARQUEKEY_KEK">, orderId: string) {
  return createHmac("sha256", purchaseKey(config)).update(orderId).digest("base64url");
}

export function purchaseToken(config: Pick<BaseDeps["config"], "MARQUEKEY_KEK">, orderId: string): string {
  return `${orderId}.${signOrder(config, orderId)}`;
}

export function orderOfPurchaseToken(
  config: Pick<BaseDeps["config"], "MARQUEKEY_KEK">,
  token: string | undefined,
): string | null {
  const [orderId = "", signed = "", ...rest] = (token ?? "").split(".");
  if (rest.length > 0 || orderId === "" || !timingSafeEqual(signed, signOrder(config, orderId))) {
    return null;
  }
  return orderId;
}

export async function lockOrderOfPurchase(
  tx: Tx,
  provider: { id: string; vendorId: string; mode: string },
  purchaseRef: string,
) {
  const [order] = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.vendorId, provider.vendorId),
        eq(orders.mode, provider.mode),
        eq(orders.providerId, provider.id),
        eq(orders.externalPurchaseRef, purchaseRef),
      ),
    )
    .for("update");
  return order ?? null;
}

export function withPurchaseToken(kind: ProviderKind, checkoutUrl: string, token: string): string {
  const url = new URL(checkoutUrl);
  url.searchParams.set(PURCHASE_TOKEN_PARAMS[kind], token);
  return url.toString();
}

const buyable = (scope: StoreScope) =>
  and(
    eq(providerMappings.vendorId, scope.vendorId),
    eq(providerMappings.productId, scope.productId),
    eq(providerMappings.mode, scope.mode),
    eq(providerMappings.enabled, true),
    isNotNull(providerMappings.checkoutUrl),
    eq(paymentProviders.status, "active"),
  );

const buyableRows = (db: BaseDeps["db"], scope: StoreScope) =>
  db
    .select({ mapping: providerMappings, kind: paymentProviders.kind })
    .from(providerMappings)
    .innerJoin(
      paymentProviders,
      and(
        eq(paymentProviders.vendorId, providerMappings.vendorId),
        eq(paymentProviders.mode, providerMappings.mode),
        eq(paymentProviders.id, providerMappings.providerId),
      ),
    )
    .where(buyable(scope))
    .orderBy(asc(providerMappings.createdAt), asc(providerMappings.id));

export async function buyOptionsByPlan(db: BaseDeps["db"], scope: StoreScope): Promise<Map<string, BuyOption[]>> {
  const options = new Map<string, BuyOption[]>();
  for (const { mapping } of await buyableRows(db, scope)) {
    const list = options.get(mapping.planId) ?? [];
    list.push({
      mappingId: mapping.id,
      providerId: mapping.providerId,
      interval: mapping.interval,
      perpetual: mapping.perpetual,
      instances: mapping.instances,
    });
    options.set(mapping.planId, list);
  }
  return options;
}

export async function providerBuyUrl(db: BaseDeps["db"], scope: StoreScope): Promise<string | null> {
  const [first] = await buyableRows(db, scope);
  return first?.mapping.checkoutUrl ?? null;
}

export async function buyableMapping(db: BaseDeps["db"], scope: StoreScope, mappingId: string) {
  const rows = await buyableRows(db, scope);
  const row = rows.find((one) => one.mapping.id === mappingId);
  return row ? { ...row.mapping, providerKind: row.kind } : null;
}

export async function providerBillingLicenses(
  db: BaseDeps["db"],
  vendorId: string,
  mode: string,
  licenseIds: string[],
): Promise<Set<string>> {
  if (licenseIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .select({ licenseId: providerSubscriptions.licenseId })
    .from(providerSubscriptions)
    .innerJoin(
      paymentProviders,
      and(
        eq(paymentProviders.vendorId, providerSubscriptions.vendorId),
        eq(paymentProviders.mode, providerSubscriptions.mode),
        eq(paymentProviders.id, providerSubscriptions.providerId),
      ),
    )
    .where(
      and(
        eq(providerSubscriptions.vendorId, vendorId),
        eq(providerSubscriptions.mode, mode),
        inArray(providerSubscriptions.licenseId, licenseIds),
        eq(paymentProviders.status, "active"),
      ),
    );
  return new Set(rows.map((row) => row.licenseId));
}
