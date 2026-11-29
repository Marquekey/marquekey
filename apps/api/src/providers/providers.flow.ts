import { type ProviderEventResult, providerEvents } from "@marquekey/db/providers";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Deps, Tx } from "../infra/context.ts";
import type { ProviderClient, ProviderObject } from "../infra/providers.ts";
import { type Applied, applied } from "./providers.orders.ts";
import type { ProviderRow } from "./providers.service.ts";
import { settlePurchase } from "./providers.state.ts";

export type PurchaseSource =
  | { kind: "webhook"; eventId: string; type: string }
  | { kind: "retry"; rowId: string }
  | { kind: "sweep" };

export interface PurchaseTarget {
  object: ProviderObject;
  purchaseRef: string;
}

export const WAITING_RESULTS: readonly ProviderEventResult[] = ["unmapped", "mismatch", "pending_purchase"];

const SWEEP_EVENT = "sweep";

export function objectRefOf(object: ProviderObject): string {
  return `${object.kind}:${object.id}`;
}

export function objectOfRef(ref: string): ProviderObject {
  const separator = ref.indexOf(":");
  return { kind: ref.slice(0, separator), id: ref.slice(separator + 1) };
}

async function lockPurchase(tx: Tx, provider: ProviderRow, purchaseRef: string) {
  const key = `providers:purchase:${provider.id}:${purchaseRef}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

export async function insertEvent(
  deps: Pick<Deps, "now">,
  tx: Tx,
  provider: ProviderRow,
  values: {
    eventId: string;
    type: string;
    result: ProviderEventResult;
    objectRef: string | null;
    purchaseRef: string | null;
  },
): Promise<string | null> {
  const at = deps.now();
  const [row] = await tx
    .insert(providerEvents)
    .values({
      id: newId("ppe_", at),
      vendorId: provider.vendorId,
      mode: provider.mode,
      providerId: provider.id,
      receivedAt: at,
      ...values,
    })
    .onConflictDoNothing({ target: [providerEvents.providerId, providerEvents.eventId] })
    .returning({ id: providerEvents.id });
  return row?.id ?? null;
}

async function claimEvent(
  deps: Deps,
  tx: Tx,
  provider: ProviderRow,
  source: PurchaseSource,
  target: PurchaseTarget,
): Promise<{ id: string; type: string } | null> {
  if (source.kind === "webhook") {
    const id = await insertEvent(deps, tx, provider, {
      eventId: source.eventId,
      type: source.type,
      result: "ignored",
      objectRef: objectRefOf(target.object),
      purchaseRef: target.purchaseRef,
    });
    return id === null ? null : { id, type: source.type };
  }
  if (source.kind === "sweep") {
    return null;
  }
  const [row] = await tx
    .select({ id: providerEvents.id, type: providerEvents.type })
    .from(providerEvents)
    .where(
      and(
        eq(providerEvents.providerId, provider.id),
        eq(providerEvents.id, source.rowId),
        inArray(providerEvents.result, [...WAITING_RESULTS]),
      ),
    )
    .for("update");
  return row ?? null;
}

async function isAlreadyWaiting(tx: Tx, provider: ProviderRow, purchaseRef: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: providerEvents.id })
    .from(providerEvents)
    .where(
      and(
        eq(providerEvents.providerId, provider.id),
        eq(providerEvents.purchaseRef, purchaseRef),
        inArray(providerEvents.result, [...WAITING_RESULTS]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function recordSweep(
  deps: Deps,
  tx: Tx,
  provider: ProviderRow,
  target: PurchaseTarget,
  outcome: Applied,
  readAt: Date,
): Promise<string | null> {
  const isWaiting = WAITING_RESULTS.includes(outcome.result);
  const isSkipped = isWaiting ? await isAlreadyWaiting(tx, provider, target.purchaseRef) : !outcome.isChanged;
  if (isSkipped) {
    return null;
  }
  return insertEvent(deps, tx, provider, {
    eventId: `${SWEEP_EVENT}:${target.purchaseRef}:${readAt.toISOString()}`,
    type: SWEEP_EVENT,
    result: outcome.result,
    objectRef: objectRefOf(target.object),
    purchaseRef: target.purchaseRef,
  });
}

async function settleEvent(tx: Tx, rowId: string, outcome: Applied) {
  await tx
    .update(providerEvents)
    .set({
      result: outcome.result,
      ...(outcome.payment === null ? {} : { amount: outcome.payment.amount, currency: outcome.payment.currency }),
    })
    .where(eq(providerEvents.id, rowId));
}

async function settleSiblings(tx: Tx, provider: ProviderRow, rowId: string | null, purchaseRef: string) {
  await tx
    .update(providerEvents)
    .set({ result: "applied" })
    .where(
      and(
        eq(providerEvents.providerId, provider.id),
        eq(providerEvents.purchaseRef, purchaseRef),
        inArray(providerEvents.result, [...WAITING_RESULTS]),
        rowId === null ? undefined : ne(providerEvents.id, rowId),
      ),
    );
}

export async function runPurchase(
  deps: Deps,
  provider: ProviderRow,
  client: ProviderClient,
  source: PurchaseSource,
  target: PurchaseTarget,
): Promise<Applied | null> {
  const readAt = deps.now();
  const current = await client.fetchCurrent(target.object);
  const terms = current === null ? null : client.mapToTerms(current);
  const outcome = await deps.db.transaction(async (tx) => {
    await lockPurchase(tx, provider, target.purchaseRef);
    const claimed = await claimEvent(deps, tx, provider, source, target);
    if (source.kind !== "sweep" && claimed === null) {
      return null;
    }
    const rowId = claimed?.id ?? null;
    const isListed = source.kind === "sweep" || claimed?.type === SWEEP_EVENT;
    const settled =
      terms === null
        ? applied("pending_purchase")
        : await settlePurchase({
            deps,
            tx,
            provider,
            client,
            purchaseRef: target.purchaseRef,
            terms,
            readAt,
            isTokenUnread: client.tokenInWebhookOnly === true && isListed,
          });
    const recorded = rowId ?? (await recordSweep(deps, tx, provider, target, settled, readAt));
    if (recorded !== null) {
      await settleEvent(tx, recorded, settled);
    }
    if (settled.result === "applied") {
      await settleSiblings(tx, provider, recorded, target.purchaseRef);
    }
    return settled;
  });
  await outcome?.after?.();
  return outcome;
}
