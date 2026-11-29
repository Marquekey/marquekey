import { licenseClaimsSchema } from "@marquekey/format/schemas";
import { signLicense } from "@marquekey/format/sign";
import { VERIFIER_ERRORS } from "@marquekey/format/verifier-errors";
import { FormatError, verifyBundle } from "@marquekey/format/verify";

const entries = [licenseClaimsSchema.safeParse, signLicense, verifyBundle, FormatError];
console.log(
  entries.every((entry) => typeof entry === "function") && VERIFIER_ERRORS.length > 0 ? "entries" : "missing",
);
