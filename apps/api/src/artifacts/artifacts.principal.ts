import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";

export function assertVendorCredential(principal: Pick<Principal, "resellerId">) {
  if (principal.resellerId !== null) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

export function visibleTo(
  principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "resellerId" | "productIds">,
  columns: { vendorId: PgColumn; mode: PgColumn; productId: PgColumn },
): SQL | undefined {
  assertVendorCredential(principal);
  const ids = principal.productIds;
  return and(
    eq(columns.vendorId, principal.vendorId),
    eq(columns.mode, principal.mode),
    ids ? inArray(columns.productId, [...ids]) : undefined,
  );
}
