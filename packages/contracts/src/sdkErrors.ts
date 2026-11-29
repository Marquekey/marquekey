import { z } from "zod";
import { docUrl, docUrlSchema, errorCodeSchema } from "./error-entry.ts";

const sdkErrorSeveritySchema = z.enum(["error", "warning", "status"]);
type SdkErrorSeverity = z.infer<typeof sdkErrorSeveritySchema>;

export const sdkErrorEntrySchema = z.strictObject({
  code: errorCodeSchema,
  severity: sdkErrorSeveritySchema,
  message: z.string().min(1),
  nextStep: z.string().min(1),
  docUrl: docUrlSchema,
  endUserMessage: z.boolean(),
});
export type SdkErrorEntry = z.infer<typeof sdkErrorEntrySchema>;

function entry<const C extends string>(
  code: C,
  severity: SdkErrorSeverity,
  message: string,
  nextStep: string,
  endUserMessage: boolean,
) {
  return { code, severity, message, nextStep, docUrl: docUrl(code), endUserMessage } as const;
}

export const SDK_ERRORS = [
  entry(
    "mode_mismatch",
    "error",
    "This key is for test mode and the app is configured with the live public key, or the other way around",
    "Use a live key, or configure mk_pub_test_... in development",
    false,
  ),
  entry(
    "instance_limit_reached",
    "error",
    "The license already has its {n} activations",
    "Deactivate an instance in the portal ({portalUrl}) or buy more",
    true,
  ),
  entry("license_expired", "error", "The license expired on {date}", "Renew at {renewUrl}", true),
  entry(
    "feature_not_licensed",
    "error",
    "The plan does not include `{feature}`",
    'Call license.upgradeUrl("{feature}")',
    true,
  ),
  entry(
    "unknown_product",
    "error",
    "The document is for another product",
    "Check `product` in the configuration",
    false,
  ),
  entry("clock_skew", "error", "The machine clock is more than 5 minutes off", "Sync the time (NTP)", true),
  entry(
    "clock_rollback",
    "error",
    "The clock went back more than 24 hours since the last valid document",
    "Fix the system clock; the license recovers when the clock is right",
    true,
  ),
  entry(
    "instance_mismatch",
    "error",
    "The document is bound to another instance key",
    "Activate this instance; do not copy license files between machines",
    true,
  ),
  entry(
    "trial_instance_mismatch",
    "error",
    "This trial key belongs to the instance that requested the trial",
    "Use the trial from that instance or buy a license",
    true,
  ),
  entry("not_yet_valid", "error", "The document is not valid until {date}", "Check the system clock", true),
  entry(
    "invalid_config",
    "error",
    "The SDK configuration is invalid ({field})",
    "Fix the option named in the message",
    false,
  ),
  entry(
    "invalid_license_key",
    "error",
    "The license key is not valid for this product and mode",
    "Check the key; keys start with mk_lic_live_ or mk_lic_test_",
    true,
  ),
  entry(
    "invalid_document",
    "error",
    "The stored license document is invalid ({cause})",
    "Activate again or install a new bundle",
    true,
  ),
  entry(
    "revoked_issuer",
    "error",
    "The license was signed by a revoked issuer",
    "Refresh online or install a new bundle from the vendor",
    true,
  ),
  entry(
    "network_error",
    "error",
    "The license server is unreachable; the stored document stays valid until {graceUntil}",
    "No action needed now; check connectivity to {src}",
    false,
  ),
  entry(
    "server_error",
    "error",
    "The license server answered {status}; the stored document stays valid",
    "No action needed now",
    false,
  ),
  entry(
    "takeover_required",
    "error",
    "Another copy of this instance is active (restored backup?)",
    "Confirm the takeover in the license screen or call license.confirmTakeover()",
    true,
  ),
  entry(
    "metadata_schema_mismatch",
    "warning",
    "The document msv {a} differs from the generated schema {b}",
    "Run `marquekey codegen`",
    false,
  ),
  entry("limit_reached", "error", "`{key}` is at its licensed limit ({n})", "Upgrade at {upgradeUrl}", true),
  entry(
    "ui_authorize_required",
    "error",
    "The license screen needs an `authorize` callback",
    "Pass authorize(req) with your admin check",
    false,
  ),
  entry(
    "dev_root_in_use",
    "warning",
    "Development root accepted",
    "Do not ship devPublicKey in production builds",
    false,
  ),
  entry(
    "dev_root_ignored",
    "warning",
    "devPublicKey ignored in a production build",
    "Use the development build of the SDK (marquekey-dev-root condition) or the marquekeydev tag only in development",
    false,
  ),
  entry(
    "artifact_integrity_failed",
    "error",
    "The downloaded file does not match the signed manifest",
    "Retry; if it repeats, contact the vendor",
    true,
  ),
  entry(
    "artifact_manifest_expired",
    "error",
    "The signed manifest of this release expired on {date}",
    "Retry later; if it repeats, ask the vendor to check the release",
    false,
  ),
  entry(
    "takeover_rate_limited",
    "error",
    "Too many takeovers in the configured window",
    "Retry after {retryAfter}",
    true,
  ),
  entry(
    "not_available",
    "error",
    "{method} is not available in this version of the SDK",
    "Update the SDK or check the changelog for when it ships",
    false,
  ),
  entry(
    "server_status.suspended",
    "status",
    "The license is suspended by the vendor",
    "Contact the vendor at {supportUrl}",
    true,
  ),
  entry(
    "server_status.ended",
    "status",
    "The contract of this license has ended",
    "Contact the vendor at {supportUrl}",
    true,
  ),
  entry(
    "server_status.revoked",
    "status",
    "The license was revoked by the vendor",
    "Contact the vendor at {supportUrl}",
    true,
  ),
] as const satisfies readonly SdkErrorEntry[];

export type SdkErrorCode = (typeof SDK_ERRORS)[number]["code"];
export const SDK_ERROR_CODES = SDK_ERRORS.map((item) => item.code);
