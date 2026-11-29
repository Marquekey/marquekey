import { drizzle } from "drizzle-orm/postgres-js";
import { siemDestinations } from "../enterprise/siem/siem.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type SiemDestinationRow = typeof siemDestinations.$inferInsert;

export const makeSiemDestination = defineFactory<SiemDestinationRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "siem_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      name: `SIEM ${id}`,
      provider: "splunk",
      config: { endpoint: "https://siem.example.test" },
      secretEnc: fixtureSealed(ctx.random),
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(siemDestinations).values(row);
  },
});
