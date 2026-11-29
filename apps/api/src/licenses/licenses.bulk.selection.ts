import { createHash } from "node:crypto";
import type { Db, Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import type { BulkSelectionInput } from "./licenses.bulk.schemas.ts";
import { type LicenseScope, visibleLicenses } from "./licenses.view.ts";

export interface SelectedLicense {
  id: string;
  revision: number;
}

export function selectionDigest(selected: readonly SelectedLicense[]): string {
  const lines = selected.map((license) => `${license.id}:${license.revision}`).join("\n");
  return createHash("sha256").update(lines).digest("hex");
}

export async function resolveSelection(db: Db | Tx, scope: LicenseScope, selection: BulkSelectionInput, cap: number) {
  const base = and(visibleLicenses(scope), eq(licenses.productId, selection.productId));
  const rows = await db
    .select({ id: licenses.id, revision: licenses.revision })
    .from(licenses)
    .where(
      and(
        base,
        selection.licenseIds ? inArray(licenses.id, selection.licenseIds) : undefined,
        selection.customerIds ? inArray(licenses.customerId, selection.customerIds) : undefined,
        selection.planId ? eq(licenses.planId, selection.planId) : undefined,
        selection.status ? eq(licenses.status, selection.status) : undefined,
      ),
    )
    .orderBy(asc(licenses.id))
    .limit(cap + 1);
  if (rows.length > cap) {
    throw new AppError(
      "invalid_request",
      defineMessage("selection: a bulk operation touches at most {max} licenses"),
      { max: cap },
      { setting: "selection" },
    );
  }
  let missing = 0;
  if (selection.licenseIds) {
    const wanted = [...new Set(selection.licenseIds)];
    const [found] = await db
      .select({ value: count() })
      .from(licenses)
      .where(and(base, inArray(licenses.id, wanted)));
    missing = wanted.length - (found?.value ?? 0);
  }
  return { selected: rows, missing };
}
