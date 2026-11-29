import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  floating_offline_requires_borrow: {
    status: 422,
    message: defineMessage("A floating plan can not be activated without network unless as a borrow"),
    nextStep: defineMessage("Borrow a seat while online, or connect the instance"),
  },
  pool_exhausted: {
    status: 409,
    message: defineMessage("Every concurrent instance of this license is in use"),
    nextStep: defineMessage("Release an instance or buy more from the portalUrl or the upgradeUrl"),
  },
  borrow_too_long: {
    status: 422,
    message: defineMessage("The borrow is longer than the vendor allows"),
    nextStep: defineMessage("Ask for a shorter borrow"),
  },
  lease_not_found: {
    status: 404,
    message: defineMessage("This instance has no such lease"),
    nextStep: defineMessage("Check out a new lease"),
  },
});
