import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("08", {
  webhook: ["artifact.published", "artifact.yanked"],
  internal: [
    "artifact.created",
    "artifact.updated",
    "artifact.file_added",
    "artifact.downloaded",
    "artifact.manifest_signed",
    "artifact.purged",
    "artifact_storage.updated",
  ],
});
