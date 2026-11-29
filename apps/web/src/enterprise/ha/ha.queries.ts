import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";
import { pollUnlessError } from "../../infra/poll.ts";

export type HaRole = "api" | "worker";

export interface HaNode {
  id: string;
  hostname: string;
  version: string;
  roles: HaRole[];
  startedAt: string;
  lastSeenAt: string;
  isStale: boolean;
}

export interface HaCheck {
  isHealthy: boolean;
  liveApiNodes: number;
  requiredApiNodes: number;
  liveWorkerNodes: number;
  requiredWorkerNodes: number;
  isDatabaseWritable: boolean;
  areBackupsCurrent: boolean;
  lastBackupAt: string | null;
}

const HA_KEY = ["ha"] as const;
const POLL_MS = 15_000;

export const haNodesQuery = queryOptions({
  queryKey: [...HA_KEY, "nodes"],
  queryFn: async () => (await api<{ data: HaNode[] }>("GET", "/v1/instance-admin/nodes")).data,
  refetchInterval: pollUnlessError(POLL_MS),
});

export const haCheckQuery = queryOptions({
  queryKey: [...HA_KEY, "check"],
  queryFn: () => api<HaCheck>("GET", "/v1/instance-admin/ha/check"),
  refetchInterval: pollUnlessError(POLL_MS),
});
