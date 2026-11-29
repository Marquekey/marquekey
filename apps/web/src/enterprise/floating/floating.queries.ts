import { pagedQuery } from "../../infra/paged.ts";

export type LeaseStatus = "live" | "released" | "expired";

export interface Lease {
  id: string;
  licenseId: string;
  activationId: string;
  hostname: string | null;
  instanceJkt: string;
  kind: "lease" | "borrow";
  status: LeaseStatus;
  grantedAt: string;
  expiresAt: string;
  releasedAt: string | null;
}

export const LEASES_KEY = ["floating", "leases"] as const;

export const leasesQuery = (licenseId: string) =>
  pagedQuery<Lease>([...LEASES_KEY, licenseId], `/v1/floating/licenses/${licenseId}/leases`);

export const SEAT_STRIP_MAX = 40;

export function poolOf(leases: readonly Pick<Lease, "kind" | "status">[], size: number) {
  const live = leases.filter((lease) => lease.status === "live");
  const borrowed = live.filter((lease) => lease.kind === "borrow").length;
  const taken = live.length;
  return { taken, borrowed, free: Math.max(size - taken, 0), isOver: taken > size };
}

export function seatStrip(pool: { taken: number; borrowed: number }, size: number) {
  const seats = Math.max(size, pool.taken);
  if (seats > SEAT_STRIP_MAX) {
    return [];
  }
  return Array.from({ length: seats }, (_, place) => {
    if (place < pool.borrowed) {
      return { place, state: "borrowed" as const };
    }
    return { place, state: place < pool.taken ? ("taken" as const) : ("free" as const) };
  });
}
