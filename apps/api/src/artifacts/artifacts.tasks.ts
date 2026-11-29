import type { Deps } from "../infra/context.ts";
import { resignDueManifests } from "./artifacts.manifest.ts";
import { purgeArtifactDownloads } from "./artifacts.retention.ts";

export const tasks = (deps: Deps) => ({
  "artifacts.purge": { run: () => purgeArtifactDownloads(deps) },
  "artifacts.manifestResign": { run: () => resignDueManifests(deps) },
});
