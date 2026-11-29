import { createHash } from "node:crypto";
import type { Db, Tx } from "@marquekey/db";
import { type FirstVerifySource, firstVerifyMetrics } from "@marquekey/db/onboarding";
import { products } from "@marquekey/db/products";
import { vendors } from "@marquekey/db/vendors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";

export const firstVerifyChannel = (vendorId: string, productId: string) =>
  `first_verify.${createHash("sha256").update(`${vendorId}:${productId}`).digest("hex").slice(0, 40)}`;

export interface FirstVerifyState {
  isMeasured: boolean;
  elapsedSeconds: number | null;
  source: FirstVerifySource | null;
}

async function originOf(db: Db | Tx, vendorId: string, productId: string): Promise<Date | null> {
  const [first] = await db
    .select({ id: products.id, createdAt: products.createdAt })
    .from(products)
    .where(eq(products.vendorId, vendorId))
    .orderBy(asc(products.createdAt), asc(products.id))
    .limit(1);
  const [mine] = await db
    .select({ createdAt: products.createdAt })
    .from(products)
    .where(and(eq(products.vendorId, vendorId), eq(products.id, productId)));
  if (!mine) {
    return null;
  }
  if (first?.id !== productId) {
    return mine.createdAt;
  }
  const [vendor] = await db.select({ createdAt: vendors.createdAt }).from(vendors).where(eq(vendors.id, vendorId));
  return vendor?.createdAt ?? mine.createdAt;
}

async function ensureMetric(tx: Tx, vendorId: string, productId: string, origin: Date) {
  const source = (await instanceSetting(tx, "instance.profile")) satisfies FirstVerifySource;
  await tx.insert(firstVerifyMetrics).values({ vendorId, productId, source, originAt: origin }).onConflictDoNothing();
}

export async function recordTestLicenseCreated(
  tx: Tx,
  scope: { vendorId: string; productId: string },
  now: Date,
  wizardCompletedAt: Date | null,
) {
  const origin = await originOf(tx, scope.vendorId, scope.productId);
  if (!origin) {
    return;
  }
  await ensureMetric(tx, scope.vendorId, scope.productId, origin);
  const where = and(eq(firstVerifyMetrics.vendorId, scope.vendorId), eq(firstVerifyMetrics.productId, scope.productId));
  await tx
    .update(firstVerifyMetrics)
    .set({ testLicenseCreatedAt: now })
    .where(and(where, isNull(firstVerifyMetrics.testLicenseCreatedAt)));
  if (wizardCompletedAt) {
    await tx
      .update(firstVerifyMetrics)
      .set({ wizardCompletedAt })
      .where(and(where, isNull(firstVerifyMetrics.wizardCompletedAt)));
  }
}

export async function measureFirstVerify(
  tx: Tx,
  activation: { vendorId: string; productId: string; mode: string; at: Date },
) {
  if (activation.mode !== "test") {
    return;
  }
  const origin = await originOf(tx, activation.vendorId, activation.productId);
  if (!origin) {
    return;
  }
  const windowHours = await vendorSetting(tx, activation.vendorId, "onboarding.firstVerifyWindowHours");
  if (activation.at.getTime() > origin.getTime() + windowHours * 3_600_000) {
    return;
  }
  await ensureMetric(tx, activation.vendorId, activation.productId, origin);
  const elapsedSeconds = Math.max(0, Math.floor((activation.at.getTime() - origin.getTime()) / 1000));
  const [measured] = await tx
    .update(firstVerifyMetrics)
    .set({ firstActivationAt: activation.at, elapsedSeconds })
    .where(
      and(
        eq(firstVerifyMetrics.vendorId, activation.vendorId),
        eq(firstVerifyMetrics.productId, activation.productId),
        isNull(firstVerifyMetrics.firstActivationAt),
      ),
    )
    .returning({ source: firstVerifyMetrics.source });
  if (!measured) {
    return;
  }
  await recordEvent(
    tx,
    { type: "system" },
    {
      action: "onboarding.first_verify",
      vendorId: activation.vendorId,
      productId: activation.productId,
      mode: "test",
      at: activation.at,
      data: { elapsedSeconds, source: measured.source },
    },
  );
  const payload = JSON.stringify({ elapsedSeconds, source: measured.source });
  await tx.execute(sql`select pg_notify(${firstVerifyChannel(activation.vendorId, activation.productId)}, ${payload})`);
}

export async function firstVerifyState(db: Db | Tx, vendorId: string, productId: string): Promise<FirstVerifyState> {
  const [row] = await db
    .select({ elapsedSeconds: firstVerifyMetrics.elapsedSeconds, source: firstVerifyMetrics.source })
    .from(firstVerifyMetrics)
    .where(and(eq(firstVerifyMetrics.vendorId, vendorId), eq(firstVerifyMetrics.productId, productId)));
  return {
    isMeasured: row?.elapsedSeconds != null,
    elapsedSeconds: row?.elapsedSeconds ?? null,
    source: row?.elapsedSeconds != null ? row.source : null,
  };
}
