import { type SQL, sql } from "drizzle-orm";

export interface QueueClaim {
  vendorId: string;
}

export interface DrainOptions<C extends QueueClaim> {
  slots: number;
  perVendor: number;
  claim: (busyVendors: readonly string[]) => Promise<C | null>;
  run: (claim: C) => Promise<void>;
  onFailure: (claim: C, error: unknown) => void;
}

export function excludingVendors(busyVendors: readonly string[]): SQL {
  if (busyVendors.length === 0) {
    return sql``;
  }
  return sql`and vendor_id not in (${sql.join(
    busyVendors.map((vendorId) => sql`${vendorId}`),
    sql`, `,
  )})`;
}

export async function drainQueue<C extends QueueClaim>(options: DrainOptions<C>): Promise<number> {
  const inFlight = new Map<string, number>();
  const running = new Set<Promise<void>>();
  const busyVendors = () =>
    [...inFlight].filter(([, count]) => count >= options.perVendor).map(([vendorId]) => vendorId);
  const release = (vendorId: string) => {
    const left = (inFlight.get(vendorId) ?? 1) - 1;
    if (left > 0) {
      inFlight.set(vendorId, left);
    } else {
      inFlight.delete(vendorId);
    }
  };
  let total = 0;
  try {
    for (;;) {
      while (running.size < options.slots) {
        const claim = await options.claim(busyVendors());
        if (!claim) {
          break;
        }
        total += 1;
        inFlight.set(claim.vendorId, (inFlight.get(claim.vendorId) ?? 0) + 1);
        const task: Promise<void> = options
          .run(claim)
          .catch((error: unknown) => options.onFailure(claim, error))
          .finally(() => {
            running.delete(task);
            release(claim.vendorId);
          });
        running.add(task);
      }
      if (running.size === 0) {
        return total;
      }
      await Promise.race(running);
    }
  } finally {
    await Promise.allSettled(running);
  }
}
