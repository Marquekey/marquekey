import {
  compareVersions,
  effectivePriority,
  RELEASE_MANIFEST_MAX_BYTES,
  releaseManifestSchema,
} from "@marquekey/contracts/release-manifest";
import { instanceUpdateState } from "@marquekey/db/instance-updates";
import { UPDATE_CHECK_PERIOD_MINUTES } from "@marquekey/platform/instance-updates/instance-updates.jobs";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import {
  type Available,
  AvailableSchema,
  ensureState,
  lockState,
  notifyOperators,
} from "./instance-updates.service.ts";
import { verifyReleaseSignature } from "./instance-updates.verify.ts";

const MANIFEST = "release-manifest.json";
const BUNDLE = "release-manifest.json.sigstore.json";

async function download(deps: Deps, url: string, timeoutMs: number): Promise<Uint8Array> {
  const response = await deps.outbound.fetch(url, { timeoutMs, maxBytes: RELEASE_MANIFEST_MAX_BYTES });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > RELEASE_MANIFEST_MAX_BYTES) {
    throw new Error(`${url} is larger than ${RELEASE_MANIFEST_MAX_BYTES} bytes`);
  }
  return bytes;
}

export async function fetchVerifiedManifest(deps: Deps, updatesUrl: string, repository: string, timeoutMs: number) {
  const manifest = await download(deps, `${updatesUrl}/${MANIFEST}`, timeoutMs);
  const bundle = await download(deps, `${updatesUrl}/${BUNDLE}`, timeoutMs);
  const tag = verifyReleaseSignature(deps.updates.trust, new TextDecoder().decode(bundle), manifest, repository);
  const parsed = releaseManifestSchema.parse(JSON.parse(new TextDecoder().decode(manifest)));
  if (tag !== `v${parsed.version}`) {
    throw new Error(`the manifest of ${parsed.version} is signed by the tag ${tag}`);
  }
  return parsed;
}

const CHECK_PERIOD_MS = UPDATE_CHECK_PERIOD_MINUTES * SECONDS.minute * 1000;

export function claimThreshold(now: Date, intervalMinutes: number): Date {
  const slot = Math.floor(now.getTime() / CHECK_PERIOD_MS) * CHECK_PERIOD_MS;
  const interval = Math.ceil((intervalMinutes * SECONDS.minute * 1000) / CHECK_PERIOD_MS) * CHECK_PERIOD_MS;
  return new Date(slot - interval + CHECK_PERIOD_MS);
}

async function claimCheck(deps: Deps, intervalMinutes: number): Promise<boolean> {
  await ensureState(deps.db);
  const now = deps.now();
  const [claimed] = await deps.db
    .update(instanceUpdateState)
    .set({ checkedAt: now })
    .where(
      and(
        eq(instanceUpdateState.id, true),
        or(
          isNull(instanceUpdateState.checkedAt),
          lt(instanceUpdateState.checkedAt, claimThreshold(now, intervalMinutes)),
        ),
      ),
    )
    .returning({ id: instanceUpdateState.id });
  return claimed !== undefined;
}

async function countFailure(deps: Deps, error: unknown, threshold: number) {
  const now = deps.now();
  deps.log("updates.check.failed", { error: error instanceof Error ? error.message : String(error) });
  await deps.db.transaction(async (tx: Tx) => {
    const state = await lockState(tx);
    const failedChecks = state.failedChecks + 1;
    await tx.update(instanceUpdateState).set({ failedChecks }).where(eq(instanceUpdateState.id, true));
    if (failedChecks % threshold !== 0) {
      return;
    }
    await notifyOperators(
      tx,
      { type: "update.checks_failing", data: { failedChecks }, name: "updates" },
      { dedupeKey: `update.checks_failing:${now.toISOString()}`, at: now },
    );
  });
}

async function offer(deps: Deps, tx: Tx, available: Available, previous: Available | null) {
  const now = deps.now();
  if (previous?.version === available.version) {
    return;
  }
  const installed = deps.config.MARQUEKEY_VERSION;
  const priority = effectivePriority(available, installed);
  await recordInstanceEvent(tx, { type: "system" }, "instance.update_available", now, {
    version: available.version,
    priority,
  });
  if (priority === "security") {
    await notifyOperators(
      tx,
      { type: "update.security_available", data: { version: available.version }, name: available.version },
      { dedupeKey: `update.security_available:${available.version}`, at: now },
    );
    return;
  }
  await notifyOperators(
    tx,
    { type: "update.available", data: { version: available.version, priority }, name: available.version },
    {
      dedupeKey: `update.available:${available.version}`,
      at: now,
      severity: priority === "urgent" ? "warning" : "info",
    },
  );
}

export async function runUpdateCheck(deps: Deps) {
  const updatesUrl = deps.updates.origin.updatesUrl;
  const repository = deps.updates.origin.repository;
  if (!updatesUrl || !repository) {
    return;
  }
  const settings = await readSettings(deps.db, [
    "updates.enabled",
    "updates.checkIntervalMinutes",
    "updates.requestTimeoutSeconds",
    "updates.failedChecksBeforeNotice",
  ]);
  if (!settings["updates.enabled"] || (await instanceSetting(deps.db, "instance.profile")) === "cloud") {
    return;
  }
  if (!(await claimCheck(deps, settings["updates.checkIntervalMinutes"]))) {
    return;
  }
  let manifest: Awaited<ReturnType<typeof fetchVerifiedManifest>>;
  try {
    manifest = await fetchVerifiedManifest(
      deps,
      updatesUrl,
      repository,
      settings["updates.requestTimeoutSeconds"] * 1000,
    );
  } catch (error) {
    await countFailure(deps, error, settings["updates.failedChecksBeforeNotice"]);
    return;
  }
  const installed = deps.config.MARQUEKEY_VERSION;
  const available = AvailableSchema.parse(manifest);
  await deps.db.transaction(async (tx: Tx) => {
    const state = await lockState(tx);
    const highest = state.highestVerified;
    const isStale =
      highest !== null && compareVersions(available.version, highest) < 0 && compareVersions(installed, highest) < 0;
    const isNewer = !isStale && compareVersions(available.version, installed) > 0;
    const nextHighest =
      highest === null || compareVersions(available.version, highest) > 0 ? available.version : highest;
    await tx
      .update(instanceUpdateState)
      .set({
        failedChecks: 0,
        highestVerified: nextHighest,
        ...(isStale ? {} : { available: isNewer ? available : null }),
      })
      .where(eq(instanceUpdateState.id, true));
    if (isNewer) {
      await offer(deps, tx, available, state.available);
    }
  });
}
