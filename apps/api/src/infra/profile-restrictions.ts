export const CLOUD_FIXED: Readonly<Record<string, unknown>> = {
  "webhooks.allowPrivateTargets": false,
  "kms.allowPrivateAddresses": false,
  "emails.smtpAllowPrivateHosts": false,
};

export const CLOUD_NOT_APPLICABLE_PREFIXES: readonly string[] = ["backups."];
