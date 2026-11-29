import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export type UpdatePriority = "standard" | "urgent" | "security";
export type UpdateStatus = "pending" | "running" | "succeeded" | "rolled_back" | "failed";
export type UpdateStep = "pulling" | "backing_up" | "migrating" | "started" | "rolling_back";
export type PanelReason =
  | "cloud"
  | "not_configured"
  | "disabled"
  | "ha"
  | "external_database"
  | "no_host_unit"
  | "postgres_major_changed"
  | "below_minimum_version";

export type UpdateFailureCode =
  | "request_write_failed"
  | "request_invalid"
  | "version_unavailable"
  | "installer_unsigned"
  | "version_not_newer"
  | "below_minimum_version"
  | "postgres_major_changed"
  | "panel_not_allowed"
  | "not_enough_space"
  | "pull_failed"
  | "image_unsigned"
  | "backup_failed"
  | "migration_failed"
  | "rollback_failed"
  | "interrupted"
  | "superseded"
  | "host_unreachable";

export interface AvailableUpdate {
  version: string;
  notes: string;
  releasedAt: string;
  priority: UpdatePriority;
  minimumVersion: string;
}

export interface InstanceUpdate {
  id: string;
  fromVersion: string;
  toVersion: string;
  source: "panel" | "console" | "rollback";
  status: UpdateStatus;
  step: UpdateStep | null;
  failureCode: UpdateFailureCode | null;
  failureMessage: string | null;
  warnings: ("offsite_backup_failed" | "post_steps_failed")[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface InstanceUpdates {
  version: string;
  configured: boolean;
  available: AvailableUpdate | null;
  panel: { available: boolean; reason: PanelReason | null };
  updateCommand: string | null;
  minimumUpdateCommand: string | null;
  resumeCommand: string;
  pollSeconds: number;
  current: (InstanceUpdate & { stuck: boolean }) | null;
}

export const UPDATES_KEY = ["updates"] as const;

export function isUpdateOpen(updates: Pick<InstanceUpdates, "current"> | undefined): boolean {
  return updates?.current?.status === "pending" || updates?.current?.status === "running";
}

export const updatesQuery = queryOptions({
  queryKey: UPDATES_KEY,
  queryFn: () => api<InstanceUpdates>("GET", "/v1/updates"),
});

export const updateHistoryQuery = pagedQuery<InstanceUpdate>(["updates", "history"], "/v1/updates/history");
