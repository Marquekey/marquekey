import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  environment_limit_reached: {
    status: 409,
    message: defineMessage("This product already has the most environments allowed"),
    nextStep: defineMessage("Archive an environment or raise the limit in the settings"),
  },
  environment_exists: {
    status: 409,
    message: defineMessage("This product already has an environment with that slug"),
    nextStep: defineMessage("Choose another slug: an archived environment keeps its slug"),
  },
  environment_archived: {
    status: 409,
    message: defineMessage("This environment is archived"),
    nextStep: defineMessage("Create a new environment to keep working"),
  },
});
