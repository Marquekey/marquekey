import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export interface AppEvent {
  id: string;
  at: string;
  mode: string | null;
  productId: string | null;
  actorType: string;
  actorId: string | null;
  action: string;
  licenseId: string | null;
  customerId: string | null;
  requestId: string | null;
  data: Record<string, unknown>;
}

export interface EventFilters {
  productId: string | null;
  licenseId: string;
  customerId: string;
  action: string;
  from: string;
  to: string;
}

const EVENTS_KEY = ["events"] as const;

export const NO_EVENT_FILTERS: EventFilters = {
  productId: null,
  licenseId: "",
  customerId: "",
  action: "",
  from: "",
  to: "",
};

function startOfDayIso(date: string): string {
  return date ? new Date(`${date}T00:00:00`).toISOString() : "";
}

function endOfDayIso(date: string): string {
  return date ? new Date(`${date}T23:59:59.999`).toISOString() : "";
}

export function settledEventFilters(filters: EventFilters, settledLicenseId: string): EventFilters {
  return { ...filters, licenseId: settledLicenseId };
}

export const eventsQuery = (filters: EventFilters) =>
  pagedQuery<AppEvent>(
    [...EVENTS_KEY, filters],
    withQuery("/v1/events", {
      productId: filters.productId,
      licenseId: filters.licenseId,
      customerId: filters.customerId,
      action: filters.action,
      from: startOfDayIso(filters.from),
      to: endOfDayIso(filters.to),
      limit: 50,
    }),
  );
