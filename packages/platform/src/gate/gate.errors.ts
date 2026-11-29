import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = {
  ...defineErrors("01", {
    feature_not_licensed: {
      status: 403,
      message: defineMessage("This capability is not included in the license of this Marquekey"),
      nextStep: defineMessage(
        "Open Settings, License to activate a license that includes it, or follow the upgradeUrl",
      ),
    },
    marquekey_limit_reached: {
      status: 409,
      message: defineMessage("The license of this Marquekey reached its limit for this capability"),
      nextStep: defineMessage(
        "Raise the limit with an upgrade (see upgradeUrl) and use Refresh now in Settings, License",
      ),
    },
    marquekey_license_not_required: {
      status: 409,
      message: defineMessage("This build of Marquekey has no license key: every capability is already on"),
      nextStep: defineMessage("Nothing to do; a build with the license key of Marquekey asks for a license"),
    },
    marquekey_license_rejected: {
      status: 422,
      message: defineMessage("The license of Marquekey was rejected"),
      nextStep: defineMessage("Check the license key or the file from the issuer, or ask the issuer for a new one"),
    },
    marquekey_license_unreachable: {
      status: 503,
      message: defineMessage("The license server of Marquekey did not answer"),
      nextStep: defineMessage("Try again later, or activate the license offline with a request file"),
    },
  }),
  ...defineErrors("07", {
    plan_not_purchasable: {
      status: 409,
      message: defineMessage("This plan can not be issued today"),
      nextStep: defineMessage("Contact sales"),
    },
  }),
};
