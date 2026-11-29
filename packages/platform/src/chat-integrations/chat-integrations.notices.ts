import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

const REASONS = {
  webhook_not_found: defineMessage("The provider no longer knows this address"),
  address_not_allowed: defineMessage("The address points to a private network"),
};

export const NOTICES = {
  "chat.integration_failed": notice("03", {
    group: "integrations",
    description: defineMessage("A chat integration stopped delivering"),
    severity: "warning",
    audience: { kind: "permission", permission: "chat:manage" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({
      integrationId: z.string(),
      provider: z.enum(["slack", "discord", "teams"]),
      reason: z.enum(["webhook_not_found", "address_not_allowed"]),
    }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("The chat integration {name} stopped delivering"), { name: subject.name }),
      text: _(
        defineMessage("{reason}. Messages are not sent until you save a new address or send a test that works."),
        { reason: _(REASONS[data.reason]) },
      ),
      path: "/organization/chat-integrations",
      fields: [{ label: _(defineMessage("Provider")), value: data.provider }],
    }),
  }),
} as const;
