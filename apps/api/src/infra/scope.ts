import { resellers } from "@marquekey/db/resellers";
import { type Column, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import type { Principal } from "./context.ts";

export type Reach = "read" | "write";

export function resellerMatches(column: Column, principal: Pick<Principal, "resellerId">): SQL {
  return principal.resellerId === null ? isNull(column) : eq(column, principal.resellerId);
}

export function sellerMatches(column: Column, kind: Column, principal: Pick<Principal, "resellerId">): SQL {
  return principal.resellerId === null
    ? sql`(${column} is null or ${kind} = 'reseller')`
    : sql`(${column} = ${principal.resellerId} and ${kind} <> 'reseller')`;
}

function fullResellers(column: Column, vendorId: string): SQL {
  return sql`${column} in (select ${resellers.id} from ${resellers} where ${resellers.vendorId} = ${vendorId} and ${resellers.vendorAccess} = 'full')`;
}

export function resellerVisible(column: Column, principal: Pick<Principal, "vendorId" | "resellerId">): SQL {
  if (principal.resellerId !== null) {
    return eq(column, principal.resellerId);
  }
  return sql`(${column} is null or ${fullResellers(column, principal.vendorId)})`;
}

export function resellerReach(
  column: Column,
  principal: Pick<Principal, "vendorId" | "resellerId">,
  reach: Reach,
): SQL {
  return reach === "read" ? resellerVisible(column, principal) : resellerMatches(column, principal);
}

export function sellerReach(
  column: Column,
  kind: Column,
  principal: Pick<Principal, "vendorId" | "resellerId">,
  reach: Reach,
): SQL {
  if (reach === "write" || principal.resellerId !== null) {
    return sellerMatches(column, kind, principal);
  }
  return sql`(${column} is null or ${kind} = 'reseller' or ${fullResellers(column, principal.vendorId)})`;
}

export function archivedFilter(column: Column, mode: "include" | "only" | undefined): SQL | undefined {
  if (mode === "include") {
    return undefined;
  }
  return mode === "only" ? isNotNull(column) : isNull(column);
}
