import { artifactDownloads, artifactFiles, artifacts } from "@marquekey/db/artifacts";
import { deleteWhere, isPurgedMode, type TestDataPurge } from "@marquekey/db/purge";
import { and, eq, inArray } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import { removeStoredFile } from "./artifacts.storage.ts";

export const purges: readonly TestDataPurge<Deps>[] = [
  {
    name: "artifact_downloads",
    order: 5,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        artifactDownloads,
        artifactDownloads.id,
        and(
          eq(artifactDownloads.vendorId, scope.vendorId),
          isPurgedMode(artifactDownloads.mode, scope),
          scope.productId === null ? undefined : eq(artifactDownloads.productId, scope.productId),
        ),
        limit,
      ),
  },
  {
    name: "artifact_files",
    order: 6,
    run: async (tx, scope, limit, _memory, deps) => {
      const files = await tx
        .select()
        .from(artifactFiles)
        .where(
          and(
            eq(artifactFiles.vendorId, scope.vendorId),
            isPurgedMode(artifactFiles.mode, scope),
            scope.productId === null ? undefined : eq(artifactFiles.productId, scope.productId),
          ),
        )
        .limit(limit);
      for (const file of files) {
        if (file.purgedAt !== null) {
          continue;
        }
        await removeStoredFile(deps, tx, file).catch((error: unknown) =>
          deps.log("artifacts.test_file_not_removed", {
            vendorId: file.vendorId,
            fileId: file.id,
            error: String(error),
          }),
        );
      }
      if (files.length > 0) {
        await tx.delete(artifactFiles).where(
          and(
            eq(artifactFiles.vendorId, scope.vendorId),
            inArray(
              artifactFiles.id,
              files.map((file) => file.id),
            ),
          ),
        );
      }
      return files.length;
    },
  },
  {
    name: "artifacts",
    order: 7,
    run: (tx, scope, limit) =>
      deleteWhere(
        tx,
        artifacts,
        artifacts.id,
        and(
          eq(artifacts.vendorId, scope.vendorId),
          isPurgedMode(artifacts.mode, scope),
          scope.productId === null ? undefined : eq(artifacts.productId, scope.productId),
        ),
        limit,
      ),
  },
];
