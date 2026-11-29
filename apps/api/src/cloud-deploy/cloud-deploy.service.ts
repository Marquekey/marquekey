import { storageDestinations } from "@marquekey/db/storage-destinations";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../infra/context.ts";
import { identityFromKeyFile } from "../instance-backups/instance-backups.age.ts";
import { setBackupDestinationsAs } from "../instance-backups/instance-backups.destinations.ts";
import { activeRecoveryKey, installRecoveryKey } from "../instance-backups/instance-backups.keys.ts";
import { manifestKeyFrom } from "../instance-backups/instance-backups.manifest.ts";
import { storeTlsAskSecret } from "../internal/internal.service.ts";
import { applyAllowedSettings, CLOUD_DEPLOY_SETTINGS } from "../settings/settings.service.ts";
import { S3Config, S3Secrets } from "../storage-destinations/storage-destinations.s3.ts";
import { createDestinationAs, updateDestinationAs } from "../storage-destinations/storage-destinations.service.ts";

export const DeployInput = z.strictObject({
  settings: z.record(z.string(), z.unknown()).default({}),
  edgeSecret: z.string().min(1).optional(),
  backups: z
    .strictObject({
      recoveryKey: z.string().min(1),
      destination: z.strictObject({
        name: z.string().min(1).max(100),
        config: S3Config,
        secrets: S3Secrets,
      }),
    })
    .optional(),
  data: z
    .strictObject({
      destination: z.strictObject({
        name: z.string().min(1).max(100),
        config: S3Config,
        secrets: S3Secrets,
      }),
    })
    .optional(),
});

export type DeployInputValue = z.infer<typeof DeployInput>;

const SYSTEM = { type: "system" } as const;

async function provisionBackups(deps: Deps, input: NonNullable<DeployInputValue["backups"]>) {
  const identity = await identityFromKeyFile(input.recoveryKey);
  if (!identity) {
    throw new Error("backups.recoveryKey holds no AGE-SECRET-KEY-PQ-1 line");
  }
  const active = await activeRecoveryKey(deps.db);
  if (active?.recipient !== identity.recipient) {
    await installRecoveryKey(deps, SYSTEM, {
      recipient: identity.recipient,
      manifestKey: manifestKeyFrom(identity.identity),
    });
  }
  const { name, config, secrets } = input.destination;
  const [existing] = await deps.db.select().from(storageDestinations).where(eq(storageDestinations.name, name));
  const destination = existing
    ? await updateDestinationAs(deps, SYSTEM, existing.id, { config, secrets })
    : await createDestinationAs(deps, SYSTEM, { name, config, secrets });
  await setBackupDestinationsAs(deps, SYSTEM, [destination.id]);
}

async function provisionData(deps: Deps, input: NonNullable<DeployInputValue["data"]>) {
  const { name, config, secrets } = input.destination;
  const [existing] = await deps.db.select().from(storageDestinations).where(eq(storageDestinations.name, name));
  const destination = existing
    ? await updateDestinationAs(deps, SYSTEM, existing.id, { config, secrets })
    : await createDestinationAs(deps, SYSTEM, { name, config, secrets });
  await applyAllowedSettings(
    deps,
    [{ name: "cloud.data.destinationId", value: destination.id }],
    CLOUD_DEPLOY_SETTINGS,
  );
}

export async function provisionCloud(deps: Deps, input: DeployInputValue): Promise<string[]> {
  const done: string[] = [];
  const changes = Object.entries(input.settings).map(([name, value]) => ({ name, value }));
  if (changes.length > 0) {
    await applyAllowedSettings(deps, changes, CLOUD_DEPLOY_SETTINGS);
    done.push(...changes.map((change) => change.name));
  }
  if (input.edgeSecret !== undefined) {
    await storeTlsAskSecret(deps, input.edgeSecret);
    done.push("edge secret");
  }
  if (input.backups) {
    await provisionBackups(deps, input.backups);
    done.push("backups");
  }
  if (input.data) {
    await provisionData(deps, input.data);
    done.push("data");
  }
  return done;
}
