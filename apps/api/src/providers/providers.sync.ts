import { paymentProviders, providerEvents } from "@marquekey/db/providers";
import { addHours } from "@marquekey/platform/time";
import { and, asc, count, eq, inArray, isNotNull } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { failureOf, messageOf } from "../infra/errors.ts";
import { ProviderApiError, type ProviderClient } from "../infra/providers.ts";
import { vendorSetting } from "../infra/settings.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { objectOfRef, runPurchase } from "./providers.flow.ts";
import { SYSTEM } from "./providers.orders.ts";
import {
  assertWholeVendor,
  findProvider,
  type ProviderRow,
  providerClientOf,
  providerFailure,
  providerView,
} from "./providers.service.ts";

const SWEPT_STATUSES: readonly ProviderRow["status"][] = ["active", "error"];
const DAY_LENGTH = 10;

export interface SweepCounts {
  read: number;
  failed: number;
}

async function sweepRecent(deps: Deps, provider: ProviderRow, client: ProviderClient, seen: Set<string>) {
  const hours = await vendorSetting(deps.db, provider.vendorId, "providers.syncRetryWindowHours");
  const objects = await client.listRecent(addHours(deps.now(), -hours));
  let failed = 0;
  for (const object of objects) {
    try {
      const purchaseRef = await client.purchaseRef(object);
      if (purchaseRef === null || seen.has(purchaseRef)) {
        continue;
      }
      seen.add(purchaseRef);
      await runPurchase(deps, provider, client, { kind: "sweep" }, { object, purchaseRef });
    } catch (error) {
      failed += 1;
      deps.log("providers.sweep.item_failed", { providerId: provider.id, objectId: object.id, ...failureOf(error) });
    }
  }
  return failed;
}

async function sweepWaiting(deps: Deps, provider: ProviderRow, client: ProviderClient, seen: Set<string>) {
  const rows = await deps.db
    .select({ id: providerEvents.id, objectRef: providerEvents.objectRef, purchaseRef: providerEvents.purchaseRef })
    .from(providerEvents)
    .where(
      and(
        eq(providerEvents.providerId, provider.id),
        eq(providerEvents.result, "pending_purchase"),
        isNotNull(providerEvents.objectRef),
        isNotNull(providerEvents.purchaseRef),
      ),
    )
    .orderBy(asc(providerEvents.receivedAt), asc(providerEvents.id));
  let failed = 0;
  for (const row of rows) {
    if (row.objectRef === null || row.purchaseRef === null || seen.has(row.purchaseRef)) {
      continue;
    }
    seen.add(row.purchaseRef);
    try {
      await runPurchase(
        deps,
        provider,
        client,
        { kind: "retry", rowId: row.id },
        { object: objectOfRef(row.objectRef), purchaseRef: row.purchaseRef },
      );
    } catch (error) {
      failed += 1;
      deps.log("providers.sweep.item_failed", { providerId: provider.id, eventId: row.id, ...failureOf(error) });
    }
  }
  return failed;
}

export async function sweepProvider(deps: Deps, provider: ProviderRow): Promise<SweepCounts> {
  const client = await providerClientOf(deps, provider);
  const seen = new Set<string>();
  const failed = (await sweepRecent(deps, provider, client, seen)) + (await sweepWaiting(deps, provider, client, seen));
  await deps.db
    .update(paymentProviders)
    .set({ lastSweptAt: deps.now(), lastError: null })
    .where(eq(paymentProviders.id, provider.id));
  return { read: seen.size, failed };
}

async function recordSweepFailure(deps: Deps, provider: ProviderRow, error: unknown) {
  const isRejected = error instanceof ProviderApiError && (error.status === 401 || error.status === 403);
  deps.log("providers.sweep.failed", { providerId: provider.id, ...failureOf(error) });
  await deps.db.transaction(async (tx) => {
    await tx
      .update(paymentProviders)
      .set({
        status: isRejected ? "revoked" : provider.status,
        lastError: isRejected ? "key_rejected" : messageOf(error),
      })
      .where(eq(paymentProviders.id, provider.id));
    if (isRejected) {
      await recordEvent(tx, SYSTEM, {
        action: "provider.error",
        vendorId: provider.vendorId,
        mode: provider.mode,
        at: deps.now(),
        data: { providerId: provider.id, kind: provider.kind, status: "revoked", reason: "key_rejected" },
      });
    }
  });
}

async function noticeUnmapped(deps: Deps, provider: ProviderRow) {
  const [row] = await deps.db
    .select({ total: count() })
    .from(providerEvents)
    .where(and(eq(providerEvents.providerId, provider.id), eq(providerEvents.result, "unmapped")));
  const total = row?.total ?? 0;
  if (total === 0) {
    return;
  }
  const at = deps.now();
  await deps.db.transaction((tx) =>
    emitNotice(tx, {
      type: "provider.events_unmapped",
      vendorId: provider.vendorId,
      resellerId: null,
      mode: modeOf(provider.mode),
      subject: { type: "payment_provider", ref: provider.id, name: provider.accountLabel },
      data: { providerId: provider.id, count: total },
      dedupeKey: `provider.events_unmapped:${provider.id}:${at.toISOString().slice(0, DAY_LENGTH)}`,
      at,
    }),
  );
}

export async function sweepProviders(base: Deps): Promise<number> {
  const rows = await base.db
    .select()
    .from(paymentProviders)
    .where(inArray(paymentProviders.status, ["active", "error", "revoked"]))
    .orderBy(asc(paymentProviders.id));
  let swept = 0;
  for (const provider of rows) {
    const deps = await withVendor(base, provider.vendorId);
    if (SWEPT_STATUSES.includes(provider.status)) {
      try {
        await sweepProvider(deps, provider);
        swept += 1;
      } catch (error) {
        await recordSweepFailure(deps, provider, error);
      }
    }
    await noticeUnmapped(deps, provider);
  }
  return swept;
}

export async function syncProviderNow(deps: Deps, principal: Principal, id: string) {
  assertWholeVendor(principal);
  const provider = await findProvider(deps.db, principal, id);
  const counts = await sweepProvider(deps, provider).catch((error: unknown) => {
    throw providerFailure(error);
  });
  return { provider: providerView(await findProvider(deps.db, principal, id)), ...counts };
}
