import { devListenSecrets, devListenSessions } from "@marquekey/db/dev-listen";
import { isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, inArray, sql } from "drizzle-orm";
import { LISTEN_END, listenChannel } from "./dev-listen.service.ts";

export const purges: readonly TestDataPurge[] = [
  {
    name: "devListenSessions",
    order: 12,
    run: async (tx, scope, limit) => {
      const rows = await tx
        .select({ id: devListenSessions.id })
        .from(devListenSessions)
        .where(
          and(
            eq(devListenSessions.vendorId, scope.vendorId),
            isPurgedMode(devListenSessions.mode, scope),
            scope.productId === null ? undefined : sql`${scope.productId} = any(${devListenSessions.productIds})`,
          ),
        )
        .limit(limit);
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) {
        return 0;
      }
      await tx
        .delete(devListenSessions)
        .where(and(eq(devListenSessions.vendorId, scope.vendorId), inArray(devListenSessions.id, ids)));
      for (const id of ids) {
        await tx.execute(sql`select pg_notify(${listenChannel(id)}, ${LISTEN_END})`);
      }
      return ids.length;
    },
  },
  {
    name: "devListenSecrets",
    order: 13,
    run: async (tx, scope) => {
      if (scope.productId !== null) {
        return 0;
      }
      const removed = await tx
        .delete(devListenSecrets)
        .where(and(eq(devListenSecrets.vendorId, scope.vendorId), isPurgedMode(devListenSecrets.mode, scope)))
        .returning({ id: devListenSecrets.credentialId });
      return removed.length;
    },
  },
];
