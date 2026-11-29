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
    dataSchema: z.object({
      provider: z.string(),
      mldsaKeyRef: z.string(),
      ed25519KeyRef: z.string(),
      code: z.enum(["kms_unavailable", "kms_message_too_large"]),
    }),
    render: ({ data }, _) => ({
      title: _(defineMessage("A key management service key stopped signing")),
      text:
        data.code === "kms_message_too_large"
          ? _(
              defineMessage(
                "A document is larger than the key management service signs with {mldsaKeyRef} and {ed25519KeyRef}. Instances keep their current documents. Reduce the document or move the key out of the key management service.",
              ),
              { mldsaKeyRef: data.mldsaKeyRef, ed25519KeyRef: data.ed25519KeyRef },
            )
          : _(
              defineMessage(
                "The server could not sign with {mldsaKeyRef} and {ed25519KeyRef}. Instances keep their current documents and new activations fail until the service answers, or until you rotate the issuer to another key.",
              ),
              { mldsaKeyRef: data.mldsaKeyRef, ed25519KeyRef: data.ed25519KeyRef },
            ),
      path: null,
      fields: [
        { label: _(defineMessage("ML-DSA-65 key")), value: data.mldsaKeyRef },
        { label: _(defineMessage("Ed25519 key")), value: data.ed25519KeyRef },
        { label: _(defineMessage("Error")), value: data.code },
      ],
    }),
  }),
} as const;
