import type { Db } from "@marquekey/db";
import { resellers } from "@marquekey/db/resellers";
import { and, eq } from "drizzle-orm";
import type { Principal, Tx } from "../infra/context.ts";

export async function resellerProductOf(
  db: Db | Tx,
  principal: Pick<Principal, "vendorId" | "mode" | "resellerId">,
): Promise<string | null> {
  if (principal.resellerId === null) {
    return null;
  }
  const [row] = await db
    .select({ productId: resellers.productId })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, principal.vendorId),
        eq(resellers.mode, principal.mode),
        eq(resellers.id, principal.resellerId),
      ),
    );
  return row?.productId ?? null;
}
