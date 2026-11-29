import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("06", {
  meter_key_in_use: {
    status: 409,
    message: defineMessage("There is already an active meter with this key"),
    nextStep: defineMessage("Pick another key or archive the active meter first"),
  },
  meter_has_open_periods: {
    status: 409,
    message: defineMessage("The meter has open usage periods"),
    nextStep: defineMessage("Archive it with force to close them, or wait until they are billed"),
  },
  period_not_editable: {
    status: 409,
    message: defineMessage("The usage period is already invoiced or exported"),
    nextStep: defineMessage("Only open or closing periods can be changed"),
  },
  dispute_exists: {
    status: 409,
    message: defineMessage("This usage period already has a dispute"),
    nextStep: defineMessage("Wait for the vendor to resolve the open dispute"),
  },
  metering_requires_stripe: {
    status: 422,
    message: defineMessage("Billing by usage needs a Stripe connection with the right permissions"),
    nextStep: defineMessage("Connect Stripe for this mode and grant the permissions that are listed"),
  },
});
