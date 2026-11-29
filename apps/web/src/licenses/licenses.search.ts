import { prefixedIdSchema } from "@marquekey/contracts/primitives";
import { z } from "zod";
import type { LicenseStatus } from "./licenses.queries.ts";

export const EXPIRY_CHOICES = [7, 30, 90] as const;

const STATUSES = ["active", "suspended", "revoked"] as const satisfies readonly LicenseStatus[];

const LicenseListSearchSchema = z.object({
  status: z.enum(STATUSES).optional().catch(undefined),
  planId: prefixedIdSchema("plan_").optional().catch(undefined),
  expiringWithinDays: z.coerce
    .number()
    .pipe(z.union(EXPIRY_CHOICES.map((days) => z.literal(days))))
    .optional()
    .catch(undefined),
  overLimit: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")])
    .transform((value) => value || undefined)
    .optional()
    .catch(undefined),
});

export interface LicenseListSearch {
  status?: LicenseStatus;
  planId?: string;
  expiringWithinDays?: number;
  overLimit?: true;
}

export function validateLicenseSearch(raw: Record<string, unknown>): LicenseListSearch {
  const parsed = LicenseListSearchSchema.parse(raw);
  const result: LicenseListSearch = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== undefined) {
      Object.assign(result, { [key]: value });
    }
  }
  return result;
}

export function searchWith<K extends keyof LicenseListSearch>(
  current: LicenseListSearch,
  key: K,
  value: LicenseListSearch[K] | "" | false,
): LicenseListSearch {
  return validateLicenseSearch({ ...current, [key]: value === "" || value === false ? undefined : value });
}
