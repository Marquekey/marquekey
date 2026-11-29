import { contracts } from "./contracts.ts";
import { invalidConfig } from "./errors.ts";
import { parsedWith, type Reply, secondsOf } from "./http.ts";
import type { SignedTarget } from "./pending.ts";
import type { SavedState } from "./state.ts";

export const LEASE_NOT_FOUND = "lease_not_found";
export const POOL_EXHAUSTED = "pool_exhausted";

export type LeaseOperation = "checkout" | "renew" | "borrow";
export type LeaseKind = NonNullable<SavedState["leaseKind"]>;

export interface Leased {
  bundle: string;
  renewAfter: number;
}

export function leasePath(operation: LeaseOperation | "release"): string {
  return `leases/${operation}`;
}

export function isDocumentRoute(path: string): boolean {
  return path === "refresh" || (path.startsWith("leases/") && path !== leasePath("release"));
}

export function readLease(reply: Reply): Leased {
  const { bundle, renewAfter, expiresAt, serverTime } = parsedWith(contracts().leaseResponseSchema, reply);
  secondsOf(expiresAt, reply);
  secondsOf(serverTime, reply);
  return { bundle, renewAfter: secondsOf(renewAfter, reply) };
}

export function readReleased(reply: Reply): void {
  parsedWith(contracts().leaseReleaseResponseSchema, reply);
}

export function borrowSeconds(seconds: number): number {
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw invalidConfig("seconds");
  }
  return seconds;
}

export function leaseKindAfter(operation: LeaseOperation, current: LeaseKind | undefined): LeaseKind {
  if (operation === "borrow") {
    return "borrow";
  }
  return operation === "renew" ? (current ?? "lease") : "lease";
}

export function withLease(
  saved: SavedState,
  lease: { bundle: string; kind: LeaseKind; renewal: Pick<SavedState, "renewAfter" | "renewSeconds"> },
): SavedState {
  const { serverReason: _reason, released: _released, ...rest } = saved;
  return { ...rest, ...lease.renewal, bundle: lease.bundle, leaseKind: lease.kind, serverStatus: "active" };
}

export function withReleased(saved: SavedState, target: SignedTarget, cleared: SavedState): SavedState {
  const { lkh, activationId } = saved;
  return {
    ...cleared,
    ...(lkh === undefined ? {} : { lkh }),
    ...(activationId === undefined ? {} : { activationId }),
    released: target,
  };
}

export function withDocumentLease(saved: SavedState, grace: number, kind: LeaseKind): SavedState {
  const { leaseKind: _kind, released: _released, ...rest } = saved;
  return grace === 0 ? { ...rest, leaseKind: kind } : rest;
}

export function withoutLeaseKind(saved: SavedState): SavedState {
  const { leaseKind: _kind, ...rest } = saved;
  return rest;
}

export function withPoolExhausted(saved: SavedState): SavedState | null {
  return saved.serverReason === POOL_EXHAUSTED ? null : { ...saved, serverReason: POOL_EXHAUSTED };
}
