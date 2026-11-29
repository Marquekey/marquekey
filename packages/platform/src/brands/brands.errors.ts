import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  brand_contrast_insufficient: {
    status: 422,
    message: defineMessage("A text and background pair of the brand is below the WCAG AA contrast"),
    nextStep: defineMessage("Use the suggested color or pick colors with more contrast"),
  },
  asset_too_large: {
    status: 422,
    message: defineMessage("The file is larger than allowed for this kind of asset"),
    nextStep: defineMessage("Upload a smaller file"),
  },
  asset_type_unsupported: {
    status: 422,
    message: defineMessage("This file type is not allowed for this kind of asset"),
    nextStep: defineMessage("Upload an SVG or PNG image, or a WOFF2 font"),
  },
  brand_exists: {
    status: 409,
    message: defineMessage("The vendor already has a brand"),
    nextStep: defineMessage("Edit the existing brand; more than one brand needs the multiple brands capability"),
  },
  brand_domain_exists: {
    status: 409,
    message: defineMessage("The brand already has a domain for this purpose"),
    nextStep: defineMessage("Remove the current domain of this purpose before adding another"),
  },
  domain_not_verified: {
    status: 422,
    message: defineMessage("The domain is not verified"),
    nextStep: defineMessage("Add the TXT record shown for the domain and verify it again"),
  },
});
