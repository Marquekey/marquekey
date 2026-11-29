import { readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  compareVersions,
  effectivePriority,
  releaseManifestSchema,
  releaseVersionSchema,
} from "@marquekey/contracts/release-manifest";
import {
  INSTANCE_UPDATE_FAILURE_CODES,
  INSTANCE_UPDATE_MESSAGE_LIMIT,
  INSTANCE_UPDATE_SOURCES,
  INSTANCE_UPDATE_STEPS,
  INSTANCE_UPDATE_WARNINGS,
  instanceUpdateState,
  instanceUpdates,
} from "@marquekey/db/instance-updates";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import type { NoticeSeverity } from "@marquekey/platform/entries";
import { newId } from "@marquekey/platform/ids";
import { SECONDS } from "@marquekey/platform/time";
import { and, desc, eq, inArray, isNull, lt, min, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type EventAction, recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Deps, Session, Tx } from "../infra/context.ts";
import { AppError, failureOf, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import type { DataOf, NoticeType } from "../notifications/notifications.catalog.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";

export const RESUME_COMMAND = "sudo marquekey-admin update --resume";
export const updateCommandFor = (version: string) => `sudo marquekey-admin update --version ${version}`;

export const PANEL_REASONS = [
  "cloud",
  "not_configured",
  "disabled",
  "ha",
  "external_database",
  "no_host_unit",
  "postgres_major_changed",
  "below_minimum_version",
] as const;
export type PanelReason = (typeof PANEL_REASONS)[number];

export const AvailableSchema = releaseManifestSchema.pick({
  version: true,
  notes: true,
  releasedAt: true,
  priority: true,
  previousPriorities: true,
  minimumVersion: true,
  postgresMajor: true,
});
export type Available = z.infer<typeof AvailableSchema>;

export const HostUnitSchema = z.object({
  schema: z.literal(1),
  unit: z.literal("marquekey-update"),
  version: z.string().max(40),
  database: z.enum(["own", "external"]),
  ha: z.boolean(),
  seenAt: z.iso.datetime({ offset: true }),
});

const StatusFileSchema = z.object({
  schema: z.literal(1),
  updateId: z
    .string()
    .regex(/^iupd_[0-9A-Z]{26}$/)
    .nullable(),
  consoleKey: z.iso.datetime({ offset: true }).nullable(),
  source: z.enum(INSTANCE_UPDATE_SOURCES),
  fromVersion: releaseVersionSchema,
  toVersion: releaseVersionSchema,
  status: z.enum(["running", "succeeded", "rolled_back", "failed"]),
  step: z.enum(INSTANCE_UPDATE_STEPS).nullable(),
  failureCode: z.enum(INSTANCE_UPDATE_FAILURE_CODES).nullable(),
  failureMessage: z
    .string()
    .max(INSTANCE_UPDATE_MESSAGE_LIMIT * 4)
    .nullable(),
  warnings: z.array(z.enum(INSTANCE_UPDATE_WARNINGS)).max(INSTANCE_UPDATE_WARNINGS.length),
  startedAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type StatusFile = z.infer<typeof StatusFileSchema>;

type UpdateRow = typeof instanceUpdates.$inferSelect;
const OPEN_STATUSES: UpdateRow["status"][] = ["pending", "running"];
const STATUS_FILE_MAX_BYTES = 16_384;

export const updatePaths = (deps: Pick<Deps, "updates">) => ({
  requests: join(deps.updates.directory, "requests"),
  status: join(deps.updates.directory, "status"),
  statusFile: join(deps.updates.directory, "status", "status.json"),
  hostFile: join(deps.updates.directory, "status", "host.json"),
  marker: (id: string) => join(deps.updates.directory, "status", `${id}.json`),
  request: (id: string, extension: "req" | "tmp") => join(deps.updates.directory, "requests", `${id}.${extension}`),
});

async function readJsonFile<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null || text.length > STATUS_FILE_MAX_BYTES) {
    return null;
  }
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

export const readStatusFile = (path: string) => readJsonFile(path, StatusFileSchema);

export function parseStatus(text: string): StatusFile {
  return StatusFileSchema.parse(JSON.parse(text));
}

export async function ensureState(db: BaseDeps["db"] | Tx) {
  await db.insert(instanceUpdateState).values({ id: true }).onConflictDoNothing();
}

export async function readState(db: BaseDeps["db"] | Tx) {
  const [row] = await db.select().from(instanceUpdateState).where(eq(instanceUpdateState.id, true));
  return {
    checkedAt: row?.checkedAt ?? null,
    available: AvailableSchema.safeParse(row?.available).data ?? null,
    highestVerified: row?.highestVerified ?? null,
    failedChecks: row?.failedChecks ?? 0,
    hostUnit: HostUnitSchema.safeParse(row?.hostUnit).data ?? null,
  };
}

export async function lockState(tx: Tx) {
  await ensureState(tx);
  await tx.select().from(instanceUpdateState).where(eq(instanceUpdateState.id, true)).for("update");
  return readState(tx);
}

async function operatorVendors(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ vendorId: min(memberships.vendorId) })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(users.isInstanceOperator, true), isNull(users.deactivatedAt)))
    .groupBy(users.id);
  return [...new Set(rows.flatMap((row) => (row.vendorId ? [row.vendorId] : [])))];
}

type UpdateNoticeType = Extract<NoticeType, `update.${string}`>;

export async function notifyOperators<T extends UpdateNoticeType>(
  tx: Tx,
  notice: { type: T; data: DataOf<T>; name: string },
  input: { dedupeKey: string; at: Date; severity?: NoticeSeverity },
) {
  for (const vendorId of await operatorVendors(tx)) {
    await emitNotice(tx, {
      type: notice.type,
      vendorId,
      resellerId: null,
      subject: { type: "instance", ref: "instance", name: notice.name },
      data: notice.data,
      dedupeKey: input.dedupeKey,
      at: input.at,
      ...(input.severity ? { severity: input.severity } : {}),
    });
  }
}

async function postgresMajor(db: BaseDeps["db"]): Promise<number> {
  const [row] = await db.execute<{ version: string }>(sql`select current_setting('server_version_num') as version`);
  return Math.floor(Number(row?.version ?? 0) / 10_000);
}

function isNewer(available: Available | null, installed: string): available is Available {
  return available !== null && compareVersions(available.version, installed) > 0;
}

export async function panelState(deps: BaseDeps & Pick<Deps, "updates">) {
  const installed = deps.config.MARQUEKEY_VERSION;
  const state = await readState(deps.db);
  const available = isNewer(state.available, installed) ? state.available : null;
  const settings = await readSettings(deps.db, ["updates.enabled", "updates.hostUnitStaleHours"]);
  const host = state.hostUnit;
  const staleBefore = deps.now().getTime() - settings["updates.hostUnitStaleHours"] * SECONDS.hour * 1000;
  const reasons: [PanelReason, () => Promise<boolean> | boolean][] = [
    ["cloud", async () => (await instanceSetting(deps.db, "instance.profile")) === "cloud"],
    ["not_configured", () => !deps.updates.origin.updatesUrl || !deps.updates.origin.repository],
    ["disabled", () => !settings["updates.enabled"]],
    ["ha", () => host?.ha === true],
    ["external_database", () => host?.database === "external"],
    ["no_host_unit", () => host === null || new Date(host.seenAt).getTime() < staleBefore],
    [
      "postgres_major_changed",
      async () => available !== null && available.postgresMajor !== (await postgresMajor(deps.db)),
    ],
    ["below_minimum_version", () => available !== null && compareVersions(installed, available.minimumVersion) < 0],
  ];
  let reason: PanelReason | null = null;
  for (const [candidate, applies] of reasons) {
    if (await applies()) {
      reason = candidate;
      break;
    }
  }
  return { installed, available, reason };
}

async function lastUpdate(deps: BaseDeps) {
  const [row] = await deps.db
    .select()
    .from(instanceUpdates)
    .orderBy(sql`${instanceUpdates.createdAt} desc`, sql`${instanceUpdates.id} desc`)
    .limit(1);
  return row ?? null;
}

export function updateView(row: UpdateRow) {
  return {
    id: row.id,
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    source: row.source,
    status: row.status,
    step: row.step,
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    warnings: row.warnings,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export async function readUpdates(deps: BaseDeps & Pick<Deps, "updates">) {
  const { installed, available, reason } = await panelState(deps);
  const settings = await readSettings(deps.db, [
    "updates.startTimeoutSeconds",
    "updates.stuckAfterMinutes",
    "updates.statusPollSeconds",
  ]);
  const current = await lastUpdate(deps);
  const lastChange = current ? (current.statusUpdatedAt ?? current.startedAt ?? current.createdAt) : null;
  const stuckAfterMs =
    (settings["updates.startTimeoutSeconds"] + settings["updates.stuckAfterMinutes"] * SECONDS.minute) * 1000;
  const isStuck =
    current?.status === "running" && lastChange !== null && deps.now().getTime() - lastChange.getTime() > stuckAfterMs;
  return {
    version: installed,
    configured: Boolean(deps.updates.origin.updatesUrl && deps.updates.origin.repository),
    available: available
      ? {
          version: available.version,
          notes: available.notes,
          releasedAt: available.releasedAt,
          priority: effectivePriority(available, installed),
          minimumVersion: available.minimumVersion,
        }
      : null,
    panel: { available: available !== null && reason === null, reason },
    updateCommand: available ? updateCommandFor(available.version) : null,
    minimumUpdateCommand: available ? updateCommandFor(available.minimumVersion) : null,
    resumeCommand: RESUME_COMMAND,
    pollSeconds: settings["updates.statusPollSeconds"],
    current: current ? { ...updateView(current), stuck: isStuck } : null,
  };
}

const HISTORY_ORDER = { sort: instanceUpdates.createdAt, id: instanceUpdates.id, direction: "desc" } as const;

export async function listUpdates(deps: BaseDeps, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "iupd_");
  const rows = await deps.db
    .select()
    .from(instanceUpdates)
    .where(afterPosition(window, HISTORY_ORDER))
    .orderBy(...orderOf(HISTORY_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), updateView);
}

export async function requestUpdate(deps: Deps, session: Session) {
  await assertOperatorReauthenticated(deps, session);
  const { installed, available, reason } = await panelState(deps);
  if (!available) {
    throw new AppError("update_not_available", defineMessage("there is no version newer than {installed}"), {
      installed,
    });
  }
  if (reason) {
    throw new AppError(
      "panel_update_unavailable",
      defineMessage("this instance cannot be updated from the dashboard ({reason})"),
      { reason },
      { reason },
    );
  }
  const paths = updatePaths(deps);
  if ((await readStatusFile(paths.statusFile))?.status === "running") {
    throw new AppError("update_in_progress", defineMessage("an update runs from the server's console"));
  }
  const now = deps.now();
  const actor: Actor = { type: "user", id: session.userId };
  let row: UpdateRow;
  try {
    row = await deps.db.transaction(async (tx: Tx) => {
      const [inserted] = await tx
        .insert(instanceUpdates)
        .values({
          id: newId("iupd_", now),
          fromVersion: installed,
          toVersion: available.version,
          source: "panel",
          status: "pending",
          requestedBy: session.userId,
          createdAt: now,
        })
        .returning();
      await recordInstanceEvent(tx, actor, "instance.update_requested", now, {
        id: inserted?.id,
        version: available.version,
      });
      return inserted as UpdateRow;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("update_in_progress", defineMessage("another update of the instance is open"));
    }
    throw error;
  }
  const startTimeout = await instanceSetting(deps.db, "updates.startTimeoutSeconds");
  const content = [
    "schema=1",
    `update_id=${row.id}`,
    `version=${available.version}`,
    `start_timeout_seconds=${startTimeout}`,
    "",
  ].join("\n");
  try {
    await writeFile(paths.request(row.id, "tmp"), content, { mode: 0o600 });
    await rename(paths.request(row.id, "tmp"), paths.request(row.id, "req"));
  } catch (error) {
    deps.log("updates.request.write_failed", failureOf(error));
    await closeUpdate(deps, row.id, { status: "failed", failureCode: "request_write_failed", failureMessage: null });
    throw new AppError("request_write_failed", defineMessage("the update request could not be written"));
  }
  return updateView(row);
}

type Outcome = {
  status: "succeeded" | "rolled_back" | "failed";
  failureCode: UpdateRow["failureCode"];
  failureMessage: string | null;
  warnings?: UpdateRow["warnings"];
};

async function lostPeriod(tx: Tx, rollback: UpdateRow) {
  const [undone] = await tx
    .select({ startedAt: instanceUpdates.startedAt, createdAt: instanceUpdates.createdAt })
    .from(instanceUpdates)
    .where(
      and(
        ne(instanceUpdates.id, rollback.id),
        ne(instanceUpdates.source, "rollback"),
        eq(instanceUpdates.toVersion, rollback.fromVersion),
        eq(instanceUpdates.fromVersion, rollback.toVersion),
      ),
    )
    .orderBy(desc(instanceUpdates.createdAt))
    .limit(1);
  const lostFrom = undone?.startedAt ?? undone?.createdAt;
  const lostUntil = rollback.startedAt ?? rollback.createdAt;
  return lostFrom ? { lostFrom: lostFrom.toISOString(), lostUntil: lostUntil.toISOString() } : {};
}

async function announceFinished(tx: Tx, row: UpdateRow, at: Date) {
  if (row.status === "pending" || row.status === "running") {
    return;
  }
  const dedupeKey = `instance_update:${row.id}:${row.status}`;
  if (row.status === "succeeded") {
    const action: EventAction =
      row.source === "rollback" ? "instance.update_rolled_back_manually" : "instance.update_succeeded";
    const lost = row.source === "rollback" ? await lostPeriod(tx, row) : {};
    await recordInstanceEvent(tx, { type: "system" }, action, at, {
      id: row.id,
      fromVersion: row.fromVersion,
      toVersion: row.toVersion,
      warnings: row.warnings,
      ...lost,
    });
    await notifyOperators(
      tx,
      {
        type: "update.succeeded",
        data: { version: row.toVersion, warnings: row.warnings, ...lost },
        name: row.toVersion,
      },
      { dedupeKey, at },
    );
    return;
  }
  await recordInstanceEvent(tx, { type: "system" }, "instance.update_failed", at, {
    id: row.id,
    status: row.status,
    failureCode: row.failureCode,
  });
  await notifyOperators(
    tx,
    {
      type: "update.failed",
      data: { version: row.toVersion, status: row.status, failureCode: row.failureCode },
      name: row.toVersion,
    },
    { dedupeKey, at },
  );
}

export async function closeUpdate(deps: BaseDeps, id: string, outcome: Outcome) {
  const now = deps.now();
  await deps.db.transaction(async (tx: Tx) => {
    const [closed] = await tx
      .update(instanceUpdates)
      .set({
        status: outcome.status,
        failureCode: outcome.failureCode,
        failureMessage: outcome.failureMessage?.slice(0, INSTANCE_UPDATE_MESSAGE_LIMIT) ?? null,
        ...(outcome.warnings ? { warnings: outcome.warnings } : {}),
        finishedAt: now,
      })
      .where(and(eq(instanceUpdates.id, id), inArray(instanceUpdates.status, OPEN_STATUSES)))
      .returning();
    if (closed) {
      await announceFinished(tx, closed, now);
    }
  });
}

async function rowOfStatus(tx: Tx, status: StatusFile, now: Date): Promise<UpdateRow | undefined> {
  if (status.updateId) {
    const [row] = await tx.select().from(instanceUpdates).where(eq(instanceUpdates.id, status.updateId)).for("update");
    return row;
  }
  if (!status.consoleKey) {
    return undefined;
  }
  const [existing] = await tx
    .select()
    .from(instanceUpdates)
    .where(eq(instanceUpdates.consoleKey, status.consoleKey))
    .for("update");
  if (existing) {
    return existing;
  }
  const [inserted] = await tx
    .insert(instanceUpdates)
    .values({
      id: newId("iupd_", now),
      fromVersion: status.fromVersion,
      toVersion: status.toVersion,
      source: status.source === "panel" ? "console" : status.source,
      status: "running",
      consoleKey: status.consoleKey,
      createdAt: now,
      startedAt: new Date(status.startedAt),
    })
    .onConflictDoNothing()
    .returning();
  return inserted;
}

export async function applyStatus(deps: BaseDeps, status: StatusFile): Promise<UpdateRow | null> {
  const now = deps.now();
  const updatedAt = new Date(status.updatedAt);
  const isFinished = status.status !== "running";
  return deps.db.transaction(async (tx: Tx) => {
    const row = await rowOfStatus(tx, status, now);
    if (!row || !OPEN_STATUSES.includes(row.status)) {
      return row ?? null;
    }
    if (row.statusUpdatedAt && row.statusUpdatedAt.getTime() >= updatedAt.getTime()) {
      return row;
    }
    const [written] = await tx
      .update(instanceUpdates)
      .set({
        status: status.status,
        step: status.step,
        failureCode: status.failureCode,
        failureMessage: status.failureMessage?.slice(0, INSTANCE_UPDATE_MESSAGE_LIMIT) ?? null,
        warnings: status.warnings,
        startedAt: row.startedAt ?? new Date(status.startedAt),
        statusUpdatedAt: updatedAt,
        ...(isFinished ? { finishedAt: now } : {}),
      })
      .where(eq(instanceUpdates.id, row.id))
      .returning();
    if (written && isFinished) {
      await announceFinished(tx, written, now);
    }
    return written ?? null;
  });
}

async function remove(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

async function expireUnclaimed(deps: BaseDeps & Pick<Deps, "updates">, current: StatusFile | null) {
  const paths = updatePaths(deps);
  const minutes = await instanceSetting(deps.db, "updates.pickupTimeoutMinutes");
  const before = new Date(deps.now().getTime() - minutes * SECONDS.minute * 1000);
  const pending = await deps.db
    .select()
    .from(instanceUpdates)
    .where(and(eq(instanceUpdates.status, "pending"), lt(instanceUpdates.createdAt, before)));
  for (const row of pending) {
    const hasRequest = await stat(paths.request(row.id, "req")).then(
      () => true,
      () => false,
    );
    if (hasRequest && !(await remove(paths.request(row.id, "req")))) {
      continue;
    }
    const hasMarker = (await readStatusFile(paths.marker(row.id))) !== null;
    if (!hasRequest && (hasMarker || current?.updateId === row.id)) {
      continue;
    }
    await closeUpdate(deps, row.id, {
      status: "failed",
      failureCode: "host_unreachable",
      failureMessage: null,
    });
  }
  const leftovers = await readdir(paths.requests).catch(() => [] as string[]);
  for (const name of leftovers.filter((file) => file.endsWith(".tmp"))) {
    const info = await stat(join(paths.requests, name)).catch(() => null);
    if (info && info.mtime < before) {
      await remove(join(paths.requests, name));
    }
  }
}

async function recordHostUnit(deps: BaseDeps & Pick<Deps, "updates">) {
  const host = await readJsonFile(updatePaths(deps).hostFile, HostUnitSchema);
  if (!host) {
    return;
  }
  await ensureState(deps.db);
  await deps.db
    .update(instanceUpdateState)
    .set({ hostUnit: host })
    .where(
      and(
        eq(instanceUpdateState.id, true),
        or(
          isNull(instanceUpdateState.hostUnit),
          sql`${instanceUpdateState.hostUnit} is distinct from ${JSON.stringify(host)}::jsonb`,
        ),
      ),
    );
}

export async function syncUpdateStatus(deps: BaseDeps & Pick<Deps, "updates">, options = { onlyWhenOpen: false }) {
  const paths = updatePaths(deps);
  await recordHostUnit(deps);
  const open = await deps.db
    .select({ id: instanceUpdates.id })
    .from(instanceUpdates)
    .where(inArray(instanceUpdates.status, OPEN_STATUSES));
  const current = await readStatusFile(paths.statusFile);
  if (open.length === 0 && options.onlyWhenOpen && current?.status !== "running") {
    return;
  }
  for (const { id } of open) {
    const marker = await readStatusFile(paths.marker(id));
    if (marker?.updateId === id) {
      await applyStatus(deps, marker);
    }
  }
  if (current) {
    await applyStatus(deps, current);
  }
  await expireUnclaimed(deps, current);
}
