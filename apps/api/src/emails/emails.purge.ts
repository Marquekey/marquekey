import { emailOutbox } from "@marquekey/db/emails";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq } from "drizzle-orm";

export const purges: readonly TestDataPurge[] = [
  {
    name: "email_outbox",
    order: 92,
    run: async (tx, scope, limit) =>
      scope.productId === null
        ? deleteWhere(
            tx,
            emailOutbox,
            emailOutbox.id,
            and(eq(emailOutbox.vendorId, scope.vendorId), isPurgedMode(emailOutbox.mode, scope)),
            limit,
          )
        : 0,
  },
];
