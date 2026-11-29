export const INSTANCE_UPDATE_WARNINGS = ["offsite_backup_failed", "post_steps_failed"] as const;
export type InstanceUpdateWarning = (typeof INSTANCE_UPDATE_WARNINGS)[number];

export const INSTANCE_UPDATE_FAILURE_CODES = [
  "request_write_failed",
  "request_invalid",
  "version_unavailable",
  "installer_unsigned",
  "version_not_newer",
  "below_minimum_version",
  "postgres_major_changed",
  "panel_not_allowed",
  "not_enough_space",
  "pull_failed",
  "image_unsigned",
  "backup_failed",
  "migration_failed",
  "rollback_failed",
  "interrupted",
  "superseded",
  "host_unreachable",
] as const;
export type InstanceUpdateFailureCode = (typeof INSTANCE_UPDATE_FAILURE_CODES)[number];

export const INSTANCE_UPDATE_FINISHED_FAILURES = ["failed", "rolled_back"] as const;

export const INSTANCE_UPDATE_MESSAGE_LIMIT = 1000;
