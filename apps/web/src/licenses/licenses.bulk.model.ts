import { plural } from "@lingui/core/macro";
import { isCountInvalid, parseLimitValues } from "../infra/amounts.ts";
import type { LicenseFilters } from "./licenses.queries.ts";

export type BulkActionType =
  | "addFeatures"
  | "removeFeatures"
  | "setLimits"
  | "removeLimits"
  | "changePlan"
  | "suspend"
  | "resume";

export const BULK_ACTIONS: readonly BulkActionType[] = [
  "addFeatures",
  "removeFeatures",
  "setLimits",
  "removeLimits",
  "changePlan",
  "suspend",
  "resume",
];

export interface BulkSelection {
  productId: string;
  licenseIds?: string[];
  planId?: string;
  status?: string;
}

export interface BulkFormState {
  type: BulkActionType;
  features: string[];
  limits: Record<string, string>;
  removedLimits: string[];
  planId: string;
}

export interface BulkPreview {
  previewToken: string;
  expiresAt: string;
  total: number;
  missing: number;
  willChange: number;
  unchanged: number;
  failures: { licenseId: string; code: string; message: string }[];
}

export interface BulkOperation {
  id: string;
  status: "previewed" | "pending" | "running" | "completed";
  total: number;
  processed: number;
  changed: number;
  unchanged: number;
  failed: number;
  failures: { licenseId: string; code: string; message: string }[];
}

export function bulkSelectionOf(
  productId: string,
  filters: LicenseFilters,
  selectedIds: readonly string[],
): { selection: BulkSelection; isFilterOnly: boolean; unsupported: string[] } {
  if (selectedIds.length > 0) {
    return { selection: { productId, licenseIds: [...selectedIds] }, isFilterOnly: false, unsupported: [] };
  }
  const unsupported: string[] = [];
  if (filters.q) {
    unsupported.push("search");
  }
  if (filters.expiringWithinDays) {
    unsupported.push("ending");
  }
  if (filters.overLimit) {
    unsupported.push("overLimit");
  }
  if (filters.customerId) {
    unsupported.push("customer");
  }
  return {
    selection: {
      productId,
      ...(filters.planId ? { planId: filters.planId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    isFilterOnly: true,
    unsupported,
  };
}

export function bulkActionOf(form: BulkFormState): Record<string, unknown> | null {
  switch (form.type) {
    case "addFeatures":
    case "removeFeatures":
      return form.features.length > 0 ? { type: form.type, features: form.features } : null;
    case "setLimits": {
      if (Object.values(form.limits).some(isCountInvalid)) {
        return null;
      }
      const limits = parseLimitValues(
        Object.fromEntries(Object.entries(form.limits).filter(([, text]) => text.trim() !== "")),
      );
      return Object.keys(limits).length > 0 ? { type: "setLimits", limits } : null;
    }
    case "removeLimits":
      return form.removedLimits.length > 0 ? { type: "removeLimits", limits: form.removedLimits } : null;
    case "changePlan":
      return form.planId ? { type: "changePlan", planId: form.planId } : null;
    case "suspend":
    case "resume":
      return { type: form.type };
  }
}

export function missingText(missing: number): string {
  return plural(missing, {
    one: "# selected license was not found.",
    other: "# selected licenses were not found.",
  });
}

export function progressText(processed: number, total: number): string {
  return plural(total, {
    one: `Applying: ${processed} of # license.`,
    other: `Applying: ${processed} of # licenses.`,
  });
}
