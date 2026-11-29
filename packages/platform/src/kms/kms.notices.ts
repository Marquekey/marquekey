import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { notice } from "../entries.ts";

export const NOTICES = {
  "kms_key.failed": notice("07", {
    group: "trust",
    description: defineMessage("A key management service key stopped signing"),
    severity: "critical",
    audience: { kind: "permission", permission: "roots:manage" },
    defaults: { inApp: true, email: true },
    dataSchema: z.object({ provider: z.string(), keyRef: z.string() }),
    render: ({ data }, _) => ({
      title: _(defineMessage("A key management service key stopped signing")),
      text: _(
        defineMessage(
          "The server could not sign with {keyRef}. Instances keep their current documents and new activations fail until the service answers, or until you rotate the issuer to another key.",
        ),
        { keyRef: data.keyRef },
      ),
      path: null,
      fields: [{ label: _(defineMessage("Key")), value: data.keyRef }],
    }),
  }),
} as const;
