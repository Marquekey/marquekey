import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  reseller_ceiling_exceeded: {
    status: 422,
    message: defineMessage("The plan or the license asks for features or limits outside the ceiling of the reseller"),
    nextStep: defineMessage("Lower the terms, or ask the vendor for a new certificate with a higher ceiling"),
  },
  reseller_inactive: {
    status: 409,
    message: defineMessage("The reseller is suspended or ended"),
    nextStep: defineMessage("Resume the reseller first"),
  },
  reseller_certificate_missing: {
    status: 409,
    message: defineMessage("The reseller has no certificate signed by the root"),
    nextStep: defineMessage("Install the certificate signed by the root"),
  },
  reseller_host_missing: {
    status: 409,
    message: defineMessage("The reseller has no verified host yet"),
    nextStep: defineMessage("Verify the host of the reseller before issuing licenses"),
  },
  reseller_exists: {
    status: 409,
    message: defineMessage("Another reseller of this product and mode has this slug"),
    nextStep: defineMessage("Choose another slug"),
  },
  catalog_read_only: {
    status: 409,
    message: defineMessage("The catalog of an imported product is kept by the vendor"),
    nextStep: defineMessage("Ask the vendor for a new product package and import it"),
  },
  package_invalid: {
    status: 422,
    message: defineMessage("The product package cannot be imported"),
    nextStep: defineMessage("Download a new product package from the vendor"),
  },
  package_outdated: {
    status: 409,
    message: defineMessage("A newer package of this product is already imported"),
    nextStep: defineMessage("Import the latest package of the vendor"),
  },
  reseller_member_taken: {
    status: 409,
    message: defineMessage("The user already belongs to the vendor or to another reseller of this mode"),
    nextStep: defineMessage("Use another account for this reseller"),
  },
});
