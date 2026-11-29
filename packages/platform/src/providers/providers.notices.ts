import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "provider.event_mismatch": notice("08", {
    group: "licensing",
    description: defineMessage("A payment of an external source could not be applied"),
    severity: "critical",
    audience: { kind: "permission", permission: "providers:manage" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ providerId: z.string(), purchaseRef: z.string(), reason: z.string() }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("A payment in {source} needs attention"), { source: subject.name }),
      text: _(
        defineMessage(
          "The customer paid but the license could not be issued ({reason}). Fix the cause and use Retry in the history of the payment source.",
        ),
        { reason: data.reason },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Purchase")), value: data.purchaseRef },
        { label: _(defineMessage("Reason")), value: data.reason },
      ],
    }),
  }),
  "provider.events_unmapped": notice("08", {
    group: "licensing",
    description: defineMessage("An external source has purchases without a mapping"),
    severity: "warning",
    audience: { kind: "permission", permission: "providers:manage" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ providerId: z.string(), count: z.number().int().positive() }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{source} has purchases without a mapping"), { source: subject.name }),
      text: _(
        defineMessage(
          "{count, plural, one {# event waits} other {# events wait}} for a mapping. Map the product of the provider and use Retry in the history of the payment source.",
        ),
        { count: data.count },
      ),
      path: null,
      fields: [{ label: _(defineMessage("Events")), value: String(data.count) }],
    }),
  }),
} as const;
