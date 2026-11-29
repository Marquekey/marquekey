import { type AppEvent, eventsQuery, NO_EVENT_FILTERS } from "../events/events.queries.ts";
import type { LicenseUsage } from "../licenses/licenses.queries.ts";

export interface Instance {
  id: string;
  status: "active" | "deactivated";
  hostname: string | null;
  epoch: number | null;
  firstSeenAt: string | null;
  reportedAt: string | null;
  source: "online" | "offline" | null;
  usage: Record<string, number>;
  conflictEpoch: number | null;
  deactivatedVia: string | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export function describeInstances(usage: LicenseUsage["activations"], events: readonly AppEvent[]): Instance[] {
  const newestFirst = [...events].sort((a, b) => b.at.localeCompare(a.at));
  return usage.map((activation) => {
    const mine = newestFirst.filter((event) => text(event.data.activationId) === activation.activationId);
    const created = mine.find((event) => event.action === "activation.created");
    const deactivated = mine.find((event) => event.action === "activation.deactivated");
    const conflict = mine.find((event) => event.action === "activation.epoch_conflict");
    const replaced = newestFirst.find(
      (event) =>
        event.action === "activation.takeover" && text(event.data.previousActivationId) === activation.activationId,
    );
    const isPending = conflict !== undefined && (replaced === undefined || replaced.at < conflict.at);
    return {
      id: activation.activationId,
      status: activation.status,
      hostname: text(created?.data.hostname),
      epoch: count(created?.data.epoch),
      firstSeenAt: created?.at ?? null,
      reportedAt: activation.reportedAt,
      source: activation.source,
      usage: activation.usage,
      conflictEpoch: isPending && activation.status === "active" ? count(conflict?.data.epoch) : null,
      deactivatedVia: activation.status === "deactivated" ? text(deactivated?.data.via) : null,
    };
  });
}

export interface PendingConflict {
  activationId: string;
  licenseId: string | null;
  epoch: number | null;
  at: string;
}

export function pendingConflicts(events: readonly AppEvent[]): PendingConflict[] {
  const replaced = new Set(
    events
      .filter((event) => event.action === "activation.takeover")
      .map((event) => text(event.data.previousActivationId)),
  );
  const seen = new Set<string>();
  const pending: PendingConflict[] = [];
  for (const event of [...events].sort((a, b) => b.at.localeCompare(a.at))) {
    const activationId = text(event.data.activationId);
    if (event.action !== "activation.epoch_conflict" || !activationId || seen.has(activationId)) {
      continue;
    }
    seen.add(activationId);
    if (!replaced.has(activationId)) {
      pending.push({ activationId, licenseId: event.licenseId, epoch: count(event.data.epoch), at: event.at });
    }
  }
  return pending;
}

const CONFLICT_WINDOW_DAYS = 30;

export function conflictsSince(now: Date = new Date()): string {
  return new Date(now.getTime() - CONFLICT_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
}

export const conflictEventsQuery = (productId: string | null, action: string, since: string) =>
  eventsQuery({ ...NO_EVENT_FILTERS, productId, action, from: since });
