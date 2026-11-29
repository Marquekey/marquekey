export interface MeasuredTimed {
  readonly goalMinutes: number;
  readonly runsMinutes: readonly number[];
  readonly worstMinutes: number;
  readonly passed: boolean;
}

export interface Measured {
  readonly version: string;
  readonly date: string;
  readonly environment: string;
  readonly selfhosted: MeasuredTimed | null;
  readonly cloud: MeasuredTimed | null;
  readonly sale: MeasuredTimed | null;
  readonly snippet: { readonly lines: number; readonly restarts: number; readonly passed: boolean } | null;
}

export const measured: Measured | null = {
  version: "0.1.0-local",
  date: "2026-11-05",
  environment:
    "local Multipass VM (Ubuntu 24.04, 4 vCPU, 8 GB, arm64), host under heavy load; images from a LAN registry; not the release channel",
  selfhosted: {
    goalMinutes: 20,
    runsMinutes: [6.01, 4.86, 2.6],
    worstMinutes: 6.01,
    passed: true,
  },
  cloud: null,
  sale: null,
  snippet: {
    lines: 3,
    restarts: 5,
    passed: true,
  },
};
