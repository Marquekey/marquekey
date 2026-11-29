import { events } from "@marquekey/db/events";
import { deleteWhere, isPurgedMode, type PurgeScope, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, like, or, sql } from "drizzle-orm";
import type { Deps, Tx } from "../infra/context.ts";

const DATA_EVENT_PREFIXES = [
  "customer.",
  "contact.",
  "license.",
  "activation.",
  "usage.",
  "offline.",
  "trial.",
  "order.",
  "subscription.",
  "artifact.",
] as const;

async function purgeEvents(tx: Tx, scope: PurgeScope, limit: number): Promise<number> {
  await tx.execute(sql`select set_config('marquekey.test_purge', 'on', true)`);
  return deleteWhere(
    tx,
    events,
    events.id,
    and(
      eq(events.vendorId, scope.vendorId),
      isPurgedMode(events.mode, scope),
      or(...DATA_EVENT_PREFIXES.map((prefix) => like(events.action, `${prefix}%`))),
      scope.productId === null ? undefined : eq(events.productId, scope.productId),
    ),
    limit,
  );
}

export const purges: readonly TestDataPurge<Deps>[] = [
  {
    name: "events",
    order: 90,
    run: (tx, scope, limit, _memory, deps) =>
      deps.owner ? deps.owner.transaction((owner) => purgeEvents(owner, scope, limit)) : purgeEvents(tx, scope, limit),
  },
];
