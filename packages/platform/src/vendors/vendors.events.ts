import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "05",
  { webhook: [], internal: ["vendor.slug_changed", "vendor.deletion_requested", "vendor.deletion_canceled"] },
  {
    "vendor.slug_changed": z.strictObject({
      from: z.string().max(63),
      to: z.string().max(63),
      aliasUntil: z.iso.datetime(),
    }),
    "vendor.deletion_requested": z.strictObject({ purgeAt: z.iso.datetime(), activeInstances: z.number().int() }),
    "vendor.deletion_canceled": z.strictObject({ status: z.string().max(20) }),
  },
);
