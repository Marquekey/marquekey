import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  vendor_read_only: {
    status: 409,
    message: defineMessage("This vendor has an unpaid invoice and its configuration is read-only"),
    nextStep: defineMessage(
      "Update the payment method in Billing; licenses, sales, renewals and instances keep working meanwhile",
    ),
  },
  vendor_suspended: {
    status: 403,
    message: defineMessage("This vendor is suspended"),
    nextStep: defineMessage("Contact the operator of the instance"),
  },
  support_access_pending: {
    status: 409,
    message: defineMessage("This vendor already has a support access request open"),
    nextStep: defineMessage("Wait for the owner to answer it or for it to end, then ask again"),
  },
  support_access_inactive: {
    status: 403,
    message: defineMessage("This support access is not approved, has ended or was revoked"),
    nextStep: defineMessage("Ask the owner of the vendor for a new support access"),
  },
  support_access_read_only: {
    status: 403,
    message: defineMessage("A support access only reads the data of the vendor"),
    nextStep: defineMessage("Ask an owner of the vendor to make the change"),
  },
  key_rotation_in_progress: {
    status: 409,
    message: defineMessage("The data key of this vendor is already being rotated"),
    nextStep: defineMessage("Wait for the running rotation to finish"),
  },
});
