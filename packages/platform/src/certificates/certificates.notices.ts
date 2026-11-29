import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "domain.certificate_failed": notice("05", {
    group: "integrations",
    description: defineMessage("The certificate of a custom domain could not be issued"),
    severity: "warning",
    audience: { kind: "roles", roles: ["owner"] },
    reseller: true,
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ certificateId: z.string(), host: z.string(), error: z.string() }),
    render: ({ data }, _) => ({
      title: _(defineMessage("The certificate of {host} could not be issued"), { host: data.host }),
      text: _(
        defineMessage(
          "The domain stays verified and we keep trying. Check that {host} points to your default host and that its CAA records allow the certificate authority.",
        ),
        { host: data.host },
      ),
      path: null,
      fields: [
        { label: _(defineMessage("Domain")), value: data.host },
        { label: _(defineMessage("Error")), value: data.error },
      ],
    }),
  }),
} as const;
