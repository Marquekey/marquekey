import { INSTANCE_ROW_ID, instanceLicense } from "@marquekey/db/instance";
import type { LicenseStorage, StoredLicense } from "@marquekey/sdk";
import type { Deps, Tx } from "../infra/context.ts";

const AAD = "instance_license:storage";

type StorageDeps = Pick<Deps, "db" | "secrets" | "now">;

export interface DatabaseStorage extends LicenseStorage {
  readonly lastVersion: number | null;
}

export async function storedVersion(db: Deps["db"]): Promise<number | null> {
  const [row] = await db
    .select({ version: instanceLicense.storageVersion, storageEnc: instanceLicense.storageEnc })
    .from(instanceLicense);
  return row?.storageEnc ? row.version : null;
}

export function databaseStorage(deps: StorageDeps): DatabaseStorage {
  let lastVersion: number | null = null;
  async function save(tx: Tx, next: StoredLicense) {
    const storageEnc = await deps.secrets.seal(tx, "instance", next.data, AAD);
    const at = deps.now();
    await tx
      .insert(instanceLicense)
      .values({ id: INSTANCE_ROW_ID, state: "unlicensed", storageEnc, storageVersion: next.version, updatedAt: at })
      .onConflictDoUpdate({
        target: instanceLicense.id,
        set: { storageEnc, storageVersion: next.version, updatedAt: at },
      });
    lastVersion = next.version;
  }
  return {
    get lastVersion() {
      return lastVersion;
    },
    async read() {
      const [row] = await deps.db
        .select({ storageEnc: instanceLicense.storageEnc, version: instanceLicense.storageVersion })
        .from(instanceLicense);
      if (!row?.storageEnc) {
        lastVersion = null;
        return null;
      }
      const data = await deps.secrets.open(deps.db, "instance", row.storageEnc, AAD);
      lastVersion = row.version;
      return { version: row.version, data };
    },
    write: (next) => deps.db.transaction((tx) => save(tx, next)),
    compareAndSet: (prev, next) =>
      deps.db.transaction(async (tx) => {
        const [row] = await tx
          .select({ storageEnc: instanceLicense.storageEnc, version: instanceLicense.storageVersion })
          .from(instanceLicense)
          .for("update");
        const current = row?.storageEnc ? row.version : null;
        if (current !== (prev?.version ?? null)) {
          return false;
        }
        await save(tx, next);
        return true;
      }),
  };
}
