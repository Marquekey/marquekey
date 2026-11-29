import type { Principal } from "../../infra/context.ts";
import { visibleLicenses } from "../../licenses/licenses.view.ts";

export interface ReportScope {
  vendorId: string;
  mode: Principal["mode"];
  productId: string | null;
}

export type Cell = string | number;

export interface ReportTable {
  header: readonly string[];
  rows: Cell[][];
}

export interface Window {
  labels: string[];
  from: Date;
  to: Date;
}

export function windowOf(now: Date, months: number): Window {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const labels: string[] = [];
  for (let back = months - 1; back >= 0; back -= 1) {
    const start = new Date(Date.UTC(year, month - back, 1));
    labels.push(start.toISOString().slice(0, 7));
  }
  return {
    labels,
    from: new Date(Date.UTC(year, month - months + 1, 1)),
    to: new Date(Date.UTC(year, month + 1, 1)),
  };
}

export function monthIndex(label: string): number {
  return Number(label.slice(0, 4)) * 12 + Number(label.slice(5, 7)) - 1;
}

export function monthStart(index: number): Date {
  return new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
}

export function visibleToVendor(scope: ReportScope) {
  const principal: Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds"> = {
    vendorId: scope.vendorId,
    mode: scope.mode,
    resellerId: null,
    apiKey: null,
    productIds: null,
  };
  return visibleLicenses(principal, "read");
}

export function ratio(part: number, whole: number): string {
  return whole === 0 ? "" : (part / whole).toFixed(4);
}
