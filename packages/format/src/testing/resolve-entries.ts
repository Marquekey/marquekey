import { licenseClaimsSchema } from "@marquekey/format/schemas";
import { signLicense } from "@marquekey/format/sign";
import { VERIFIER_ERRORS } from "@marquekey/format/verifier-errors";
import { decodeRequestQr, FormatError } from "@marquekey/format/verify";

const entries = [licenseClaimsSchema.safeParse, signLicense, decodeRequestQr, FormatError];
console.log(
  entries.every((entry) => typeof entry === "function") && VERIFIER_ERRORS.length > 0 ? "entries" : "missing",
);
