import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  user_exists: {
    status: 409,
    message: defineMessage("A user with this email already exists"),
    nextStep: defineMessage("Sign in with that email, or use another one"),
  },
  last_owner: {
    status: 409,
    message: defineMessage("This would leave the vendor without an owner"),
    nextStep: defineMessage("Make another member an owner first"),
  },
  last_operator: {
    status: 409,
    message: defineMessage("This would leave the instance without an operator"),
    nextStep: defineMessage("Transfer the operator role first"),
  },
});
