import type { AuthzMatrix } from "../infra/authz.registry.ts";

export const authz: AuthzMatrix = {
  "requestLogs.list": { permission: "request_logs:read" },
  "requestLogs.retention": { permission: "request_logs:read" },
  "requestLogs.get": { permission: "request_logs:read" },
};
