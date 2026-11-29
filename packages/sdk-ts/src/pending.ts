import type { Accepted } from "./document.ts";
import { PENDING_DEACTIVATIONS_MAX, type PendingDeactivation, type SavedState } from "./state.ts";

export type SignedTarget = PendingDeactivation;

export function targetOf(accepted: Accepted, epoch: number): SignedTarget {
  return { sub: accepted.claims.sub, src: accepted.claims.src, epoch };
}

export function withoutPending(saved: SavedState, sub: string): SavedState {
  const { pendingDeactivation, ...rest } = saved;
  const kept = (pendingDeactivation ?? []).filter((pending) => pending.sub !== sub);
  return kept.length === 0 ? rest : { ...rest, pendingDeactivation: kept };
}

export function withPending(
  saved: SavedState,
  previous: Accepted | null,
  installed: { sub: string; epoch: number },
): SavedState {
  const kept = withoutPending(saved, installed.sub);
  if (previous === null || previous.claims.sub === installed.sub) {
    return kept;
  }
  const entry = targetOf(previous, installed.epoch);
  const others = (withoutPending(kept, entry.sub).pendingDeactivation ?? []).slice(1 - PENDING_DEACTIVATIONS_MAX);
  return { ...kept, pendingDeactivation: [...others, entry] };
}
