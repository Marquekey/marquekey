import { defineEvents } from "../entries.ts";

export const EVENTS = {
  ...defineEvents("01", {
    webhook: [
      "issuer.key_created",
      "issuer.certificate_installed",
      "issuer.certificate_promoted",
      "issuer.rotated",
      "issuer.revoked",
      "issuer.certificate_expiring",
      "root.created",
      "root.backup_downloaded",
      "root.imported",
      "root.custody_moved",
      "root.marked_compromised",
    ],
    internal: ["trust.review_confirmed"],
  }),
  ...defineEvents("07", {
    webhook: ["root.added", "root.promoted", "root.retired", "root.adoption_reached"],
    internal: [],
  }),
};
