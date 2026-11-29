import type { AuthzMatrix } from "../infra/authz.registry.ts";

const read = { permission: "artifacts:manage", scope: "artifacts:read" } as const;
const write = { permission: "artifacts:manage", scope: "artifacts:write", writes: "mode" } as const;

export const authz: AuthzMatrix = {
  "artifacts.list": read,
  "artifacts.get": read,
  "artifacts.create": write,
  "artifacts.update": write,
  "artifacts.publish": write,
  "artifacts.yank": write,
  "artifacts.purge": write,
  "artifacts.addFile": write,
  "artifactFiles.download": { ...read, access: "read" },
  "artifacts.uploadContent": write,
  "artifactStorage.get": { permission: "artifact_storage:manage" },
  "artifactStorage.put": { permission: "artifact_storage:manage", writes: "live" },
  "artifactStorage.verify": { permission: "artifact_storage:manage", writes: "live" },
};
