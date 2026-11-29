import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export interface RecoveryKey {
  id: string | null;
  recipient: string | null;
  fingerprint: string | null;
  createdAt: string | null;
  hasRetired: boolean;
}

interface BackupCopy {
  destinationId: string;
  destinationName: string | null;
  status: "pending" | "running" | "ok" | "failed" | "canceled" | "deleted";
  attempts: number;
  failureMessage: string | null;
}

export interface InstanceBackup {
  id: string;
  trigger: "schedule" | "manual" | "catch_up";
  status: "queued" | "running" | "ok" | "failed" | "canceled" | "expired";
  warning: "no_external_destination" | null;
  version: string;
  recoveryKeyFingerprint: string | null;
  isFromRetiredKey: boolean;
  sizeBytes: number | null;
  hasLocalCopy: boolean;
  failureMessage: string | null;
  queuedAt: string;
  finishedAt: string | null;
  copies: BackupCopy[];
}

export interface BackupSummary {
  hasRecoveryKey: boolean;
  isBackingUp: boolean;
  schedule: string;
  retentionCount: number;
  nextRunAt: string | null;
  lastBackupAt: string | null;
  destinationIds: string[];
}

export interface StorageDestination {
  id: string;
  name: string;
  provider: "s3";
  config: { endpoint?: string; region: string; bucket: string; folder?: string };
  endpoint: string;
  isInUse: boolean;
  lastTest: { at: string; ok: boolean; isCurrent: boolean; message: string | null } | null;
}

export interface PendingRestore {
  restore: { id: string; backupId: string; backupCreatedAt: string; restoredAt: string } | null;
}

export const QUERY_KEYS = {
  recoveryKey: ["recovery-key"],
  backups: ["backups"],
  backupList: ["backups", "list"],
  summary: ["backups", "summary"],
  destinations: ["storage-destinations"],
  pendingRestore: ["restores-pending"],
} as const;

export function isActive(backup: Pick<InstanceBackup, "status">): boolean {
  return backup.status === "queued" || backup.status === "running";
}

export function backupManifest(id: string) {
  return api<{ id: string; manifest: string }>("GET", `/v1/backups/${id}/manifest`);
}

export const recoveryKeyQuery = queryOptions({
  queryKey: QUERY_KEYS.recoveryKey,
  queryFn: () => api<RecoveryKey>("GET", "/v1/recovery-key"),
});

const REFRESH_WHILE_BACKING_UP_MS = 5_000;

export const summaryQuery = queryOptions({
  queryKey: QUERY_KEYS.summary,
  queryFn: () => api<BackupSummary>("GET", "/v1/backups/summary"),
  refetchInterval: (query) => (query.state.data?.isBackingUp ? REFRESH_WHILE_BACKING_UP_MS : false),
});

export const backupsQuery = pagedQuery<InstanceBackup>(QUERY_KEYS.backupList, "/v1/backups");

export const destinationsQuery = pagedQuery<StorageDestination>(QUERY_KEYS.destinations, "/v1/storage-destinations");

export const pendingRestoreQuery = queryOptions({
  queryKey: QUERY_KEYS.pendingRestore,
  queryFn: () => api<PendingRestore>("GET", "/v1/restores/pending"),
});
