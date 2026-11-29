import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  scim_conflict: {
    status: 409,
    message: defineMessage("This SCIM change conflicts with an existing user or group"),
    nextStep: defineMessage("Look the resource up with a filter, or change the value that is already taken"),
  },
  scim_mapping_exists: {
    status: 409,
    message: defineMessage("This group already has a mapping"),
    nextStep: defineMessage("Remove the mapping of the group before creating another"),
  },
});
