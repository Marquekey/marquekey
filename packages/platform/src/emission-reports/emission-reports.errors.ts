import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  emission_report_invalid: {
    status: 422,
    message: defineMessage("The emission report has a wrong signature, root, ceiling or period"),
    nextStep: defineMessage("Read the verifier code in detail and generate the report again on the reseller server"),
  },
  emission_report_pull_failed: {
    status: 502,
    message: defineMessage("The server of the reseller did not hand over the emission report"),
    nextStep: defineMessage("Check its address and API key, or ask the reseller for the report and upload it"),
  },
});
