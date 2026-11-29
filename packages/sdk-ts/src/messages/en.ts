import type { SdkMessages } from "./types.ts";

export const en = {
  instance_limit_reached:
    "All {n} activations of this license are in use. Deactivate one in the portal ({portalUrl}) or ask {vendorName} for more.",
  license_expired: "Your license expired on {date}. Renew it at {renewUrl}.",
  feature_not_licensed: "{feature} is not included in your {vendorName} plan. Upgrade at {upgradeUrl}.",
  clock_skew: "The clock of this computer is off by more than 5 minutes. Correct the date and time and try again.",
  clock_rollback: "The clock of this computer went back. Correct the date and time and the license will recover.",
  instance_mismatch: "This license belongs to another installation. Activate it again on this one.",
  trial_instance_mismatch: "This trial belongs to the installation that requested it. Use it there or buy a license.",
  not_yet_valid: "This license is not valid until {date}. Check the date and time of this computer.",
  invalid_license_key: "This license key is not valid for this product and mode. Check it and try again.",
  invalid_document: "The stored license is not valid. Activate it again or install a new license file.",
  revoked_issuer:
    "This license can no longer be trusted. Connect to the internet to refresh it or ask {vendorName} for a new license file.",
  takeover_required:
    "Another copy of this installation is active, for example from a restored backup. Confirm to use it here.",
  limit_reached: "You reached the limit of {limitLabel} ({n}). Upgrade at {upgradeUrl}.",
  artifact_integrity_failed:
    "The downloaded file is damaged or was changed. Try again; if it repeats, contact {vendorName}.",
  takeover_rate_limited: "Too many takeovers in a short time. Try again after {retryAfter}.",
  "server_status.suspended": "Your license is suspended by {vendorName}. Contact them at {supportUrl}.",
  "server_status.ended": "The contract for this license has ended. Contact {vendorName} at {supportUrl}.",
  "server_status.revoked": "Your license was revoked by {vendorName}. Contact them at {supportUrl}.",
} as const satisfies SdkMessages;
