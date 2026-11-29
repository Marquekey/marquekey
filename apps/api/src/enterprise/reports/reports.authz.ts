import type { AuthzMatrix } from "../../infra/authz.registry.ts";

const read = { permission: "reports:manage", scope: "reports:advanced" } as const;
const write = { permission: "reports:manage", scope: "reports:advanced", writes: "live" } as const;

export const authz: AuthzMatrix = {
  "reports.requestAdvanced": write,
  "reports.listRuns": read,
  "reports.getRun": read,
  "reports.downloadRun": read,
  "reports.listSchedules": read,
  "reports.deleteSchedule": write,
};
