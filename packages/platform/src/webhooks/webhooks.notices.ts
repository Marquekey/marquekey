import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "webhook.delivery_failed": notice("01", {
    group: "integrations",
    description: defineMessage("A webhook delivery failed after all its retries"),
    severity: "warning",
    audience: { kind: "permission", permission: "webhooks:manage" },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      webhookId: z.string(),
      deliveryId: z.string(),
      eventAction: z.string(),
      host: z.string(),
      attempts: z.number().int().positive(),
      status: z.number().int().nullable(),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("Webhook {name} could not deliver {event}"), {
        name: subject.name,
        event: data.eventAction,
      }),
      text: _(
        defineMessage(
          "{host} did not accept the delivery after {attempts, plural, one {# attempt} other {# attempts}}.",
        ),
        { host: data.host, attempts: data.attempts },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Endpoint")), value: data.host },
        { label: _(defineMessage("Response")), value: data.status === null ? "-" : String(data.status) },
      ],
    }),
  }),
} as const;
