import type {
  SimulatorScenario,
  SimulatorStatus,
  SimulatorSummary,
} from "@marquekey/platform/simulator/simulator.contract";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export type { SimulatorScenario, SimulatorStatus };

export interface SimulatorRun {
  id: string;
  productId: string;
  licenseId: string;
  scenario: SimulatorScenario;
  instances: number;
  minutes: number;
  usageProfile: string;
  status: SimulatorStatus;
  cancelRequested: boolean;
  summary: SimulatorSummary | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface NewSimulatorRun {
  licenseId: string;
  licenseKey: string;
  scenario: SimulatorScenario;
  instances: number;
  minutes: number;
  usageProfile: string;
}

export const SIMULATOR_KEY = ["simulator"] as const;
const POLL_MS = 2_000;

export const isOpen = (run: Pick<SimulatorRun, "status">) => run.status === "queued" || run.status === "running";

export const simulatorRunsQuery = () => pagedQuery<SimulatorRun>([...SIMULATOR_KEY, "runs"], "/v1/dev/simulator/runs");

export const simulatorRunQuery = (id: string | null) =>
  queryOptions({
    queryKey: [...SIMULATOR_KEY, "run", id],
    queryFn: () => api<SimulatorRun>("GET", `/v1/dev/simulator/runs/${id}`),
    enabled: id !== null,
    refetchInterval: (query) => (query.state.data && isOpen(query.state.data) ? POLL_MS : false),
  });

export function usageProfileOf(kind: string, days: number): string {
  return kind === "silent-after" || kind === "offline-every" ? `${kind}:${days}` : kind;
}
