import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  unknown_customer: {
    status: 422,
    message: defineMessage("The customer does not exist"),
    nextStep: defineMessage("Check the customer id in this mode"),
  },
  contact_exists: {
    status: 409,
    message: defineMessage("This customer already has a contact with this email"),
    nextStep: defineMessage("Edit the existing contact instead"),
  },
  no_contacts: {
    status: 422,
    message: defineMessage("The customer has no contacts"),
    nextStep: defineMessage("Add a contact with an email before sending the key"),
  },
  customer_exists: {
    status: 409,
    message: defineMessage("A customer with this external reference already exists"),
    nextStep: defineMessage("Use another external reference, or edit the existing customer"),
  },
  customer_archived: {
    status: 422,
    message: defineMessage("The customer is archived"),
    nextStep: defineMessage("Unarchive the customer first"),
  },
  customer_has_licenses: {
    status: 409,
    message: defineMessage("The customer has licenses and cannot be deleted"),
    nextStep: defineMessage("Archive the customer instead"),
  },
});
