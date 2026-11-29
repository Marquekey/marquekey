import { events } from "@marquekey/db/events";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import type { Harness } from "../testing.ts";

type Tenant = NonNullable<NonNullable<Parameters<typeof createFixtureContext>[1]>["tenant"]>;

let contexts = 0;

export function fixtureContextOf(harness: Harness, label: string, tenant: Tenant = {}) {
  contexts += 1;
  return createFixtureContext(harness.sql, { seed: `${label}:${contexts}`, tenant });
}

export function eventsOf(harness: Harness, vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}
