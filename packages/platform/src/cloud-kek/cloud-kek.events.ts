import { z } from "zod";
import { defineEvents } from "../entries.ts";

const version = z.number().int().min(1);

export const EVENTS = defineEvents(
  "05",
  { webhook: [], internal: ["data_key.rotated", "data_key.destroyed"] },
  {
    "data_key.rotated": z.strictObject({ retiringVersion: version, version }),
    "data_key.destroyed": z.strictObject({ version }),
  },
);
