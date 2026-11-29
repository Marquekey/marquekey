import { scimUsers } from "@marquekey/db/enterprise/scim";
import { ssoIdentities } from "@marquekey/db/enterprise/sso";
import { memberships } from "@marquekey/db/members";
import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../../infra/context.ts";

function activeScimUsers(vendorId: string) {
  return and(
    eq(scimUsers.vendorId, vendorId),
    eq(memberships.vendorId, vendorId),
    eq(memberships.userId, scimUsers.userId),
  );
}

async function holdsSsoSeat(tx: Tx, vendorId: string, userId: string): Promise<boolean> {
  const [identity] = await tx
    .select({ userId: ssoIdentities.userId })
    .from(ssoIdentities)
    .where(and(eq(ssoIdentities.vendorId, vendorId), eq(ssoIdentities.userId, userId)))
    .limit(1);
  if (identity) {
    return true;
  }
  const [provisioned] = await tx
    .select({ userId: scimUsers.userId })
    .from(scimUsers)
    .innerJoin(memberships, activeScimUsers(vendorId))
    .where(eq(scimUsers.userId, userId))
    .limit(1);
  return provisioned !== undefined;
}

export async function ssoSeatsUsedBeyond(
  tx: Tx,
  vendorId: string,
  userId: string | null,
  limit: number,
): Promise<number | null> {
  if (userId && (await holdsSsoSeat(tx, vendorId, userId))) {
    return null;
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`sso-users:${vendorId}`}))`);
  const identities = tx
    .select({ userId: ssoIdentities.userId })
    .from(ssoIdentities)
    .where(eq(ssoIdentities.vendorId, vendorId));
  const provisioned = tx
    .select({ userId: scimUsers.userId })
    .from(scimUsers)
    .innerJoin(memberships, activeScimUsers(vendorId));
  const [used] = await tx.execute<{ total: number }>(
    sql`select count(*)::int as total from (${identities} union ${provisioned}) seats`,
  );
  const total = Number(used?.total ?? 0);
  return total >= limit ? total : null;
}
