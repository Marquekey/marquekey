import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "05",
  { webhook: [], internal: ["cost_snapshots.saved"] },
  {
    "cost_snapshots.saved": z.strictObject({
      day: z.iso.date(),
      components: z.array(z.string().max(30)).max(10),
    }),
  },
);
