import { z } from "zod";
import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents(
  "07",
  {
    webhook: [
      "reseller.created",
      "reseller.updated",
      "reseller.suspended",
      "reseller.resumed",
      "reseller.ended",
      "reseller.issuer_installed",
      "reseller.issuer_revoked",
      "reseller.certificate_expiring",
      "reseller.certificate_renewed",
    ],
    internal: ["reseller.exchange_token_regenerated", "reseller_exchange.configured", "product.package_imported"],
  },
  {
    "reseller.created": z.looseObject({ via: z.enum(["plan", "manual"]), planId: z.string().optional() }),
  },
);
