import { z } from "zod";
import { defineEvents } from "../entries.ts";
import { SIMULATOR_SCENARIOS, SIMULATOR_STATUSES } from "./simulator.contract.ts";

export const EVENTS = defineEvents(
  "02",
  { webhook: [], internal: ["simulator.started", "simulator.ended"] },
  {
    "simulator.started": z.strictObject({
      runId: z.string(),
      licenseId: z.string(),
      scenario: z.enum(SIMULATOR_SCENARIOS),
      instances: z.number().int(),
    }),
    "simulator.ended": z.strictObject({
      runId: z.string(),
      status: z.enum(SIMULATOR_STATUSES),
      accepted: z.number().int(),
      rejected: z.number().int(),
    }),
  },
);
