import type { Db } from "@marquekey/db";
import { productModes } from "@marquekey/db/products";
import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "../infra/context.ts";

interface ModeScope {
  vendorId: string;
  mode: string;
}

export async function setStripeConnection(
  tx: Tx,
  scope: ModeScope & { productId: string },
  connectionId: string | null,
): Promise<void> {
  await tx
    .update(productModes)
    .set({ stripeConnectionId: connectionId })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.productId, scope.productId),
        eq(productModes.mode, scope.mode),
      ),
    );
}

export async function assignStripeConnectionToUnassigned(
  tx: Tx,
  scope: ModeScope,
  connectionId: string,
): Promise<string[]> {
  const rows = await tx
    .update(productModes)
    .set({ stripeConnectionId: connectionId })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.mode, scope.mode),
        isNull(productModes.stripeConnectionId),
      ),
    )
    .returning({ productId: productModes.productId });
  return rows.map((row) => row.productId).sort();
}

export async function productsUsingStripeConnection(
  tx: Db | Tx,
  scope: ModeScope,
  connectionId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ productId: productModes.productId })
    .from(productModes)
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.mode, scope.mode),
        eq(productModes.stripeConnectionId, connectionId),
      ),
    );
  return rows.map((row) => row.productId).sort();
}

export async function releaseStripeConnection(tx: Tx, scope: ModeScope, connectionId: string): Promise<string[]> {
  const rows = await tx
    .update(productModes)
    .set({ stripeConnectionId: null })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.mode, scope.mode),
        eq(productModes.stripeConnectionId, connectionId),
      ),
    )
    .returning({ productId: productModes.productId });
  return rows.map((row) => row.productId).sort();
}
