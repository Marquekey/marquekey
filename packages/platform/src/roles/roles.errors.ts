import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  grant_wider_than_creator: {
    status: 403,
    message: defineMessage("The role or the grant has permissions that you do not have"),
    nextStep: defineMessage("Give only permissions that you have"),
  },
  role_exists: {
    status: 409,
    message: defineMessage("A role with this name already exists"),
    nextStep: defineMessage("Choose another name or edit the existing role"),
  },
  role_limit_reached: {
    status: 409,
    message: defineMessage("This vendor has reached its limit of custom roles"),
    nextStep: defineMessage("Archive a role you do not use, or ask the operator to raise the limit"),
  },
  grant_exists: {
    status: 409,
    message: defineMessage("This subject already has a grant on this product"),
    nextStep: defineMessage("Remove the existing grant before giving another role on the same product"),
  },
});
