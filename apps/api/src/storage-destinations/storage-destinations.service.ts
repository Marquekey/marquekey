import { randomBytes } from "node:crypto";
import { instanceBackupCopies, instanceBackupDestinations } from "@marquekey/db/instance-backups";
import { storageDestinations } from "@marquekey/db/storage-destinations";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, inArray, notInArray } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, Deps, Session, Tx } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";
import { AppError, isUniqueViolation, messageOf, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { readSettings } from "../infra/settings.ts";
import {
  endpointOf,
  type ObjectStore,
  openS3Store,
  S3Config,
  type S3ConfigValue,
  S3Secrets,
  type S3SecretsValue,
} from "./storage-destinations.s3.ts";

type DestinationRow = typeof storageDestinations.$inferSelect;

const PROBE_FOLDER = ".marquekey-probe";
const LIVE_COPY_STATUSES: ("pending" | "running" | "ok")[] = ["pending", "running", "ok"];

function secretsAad(id: string) {
  return `storage_destinations:${id}:secrets`;
}

export interface DestinationInput {
  name: string;
  config: S3ConfigValue;
  secrets: S3SecretsValue;
}

async function destinationsInUse(db: Executor, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) {
    return new Set();
  }
  const chosen = await db
    .select({ id: instanceBackupDestinations.storageDestinationId })
    .from(instanceBackupDestinations)
    .where(inArray(instanceBackupDestinations.storageDestinationId, [...ids]));
  const copied = await db
    .selectDistinct({ id: instanceBackupCopies.storageDestinationId })
    .from(instanceBackupCopies)
    .where(
      and(
        inArray(instanceBackupCopies.storageDestinationId, [...ids]),
        inArray(instanceBackupCopies.status, LIVE_COPY_STATUSES),
      ),
    );
  const holdsData = (await readSettings(db, ["cloud.data.destinationId"]))["cloud.data.destinationId"];
  return new Set(
    [...chosen, ...copied].map((row) => row.id).concat(holdsData && ids.includes(holdsData) ? [holdsData] : []),
  );
}

function view(row: DestinationRow, isInUse: boolean) {
  const config = S3Config.parse(row.config);
  return {
    id: row.id,
    name: row.name,
    provider: "s3" as const,
    config,
    endpoint: endpointOf(config).origin,
    isInUse,
    lastTest: row.lastTestAt
      ? {
          at: row.lastTestAt.toISOString(),
          ok: row.lastTestOk ?? false,
          isCurrent: row.lastTestVersion === row.version,
          failedStep: row.lastTestFailedStep,
          message: row.lastTestMessage,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findRow(db: Executor, id: string, lock = false) {
  const query = db.select().from(storageDestinations).where(eq(storageDestinations.id, id));
  const [row] = lock ? await query.for("update") : await query;
  if (row?.provider !== "s3") {
    throw notFound("route");
  }
  return row;
}

function nameTaken(name: string) {
  return new AppError(
    "invalid_request",
    defineMessage("name: another destination is called {name}"),
    { name },
    { setting: "name" },
  );
}

const DESTINATIONS_ORDER: Keyset = { sort: storageDestinations.name, id: storageDestinations.id, direction: "asc" };

export async function listDestinations(deps: Pick<Deps, "db">, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "dst_");
  const rows = await deps.db
    .select()
    .from(storageDestinations)
    .where(and(eq(storageDestinations.provider, "s3"), afterPosition(window, DESTINATIONS_ORDER)))
    .orderBy(...orderOf(DESTINATIONS_ORDER))
    .limit(window.limit + 1);
  const inUse = await destinationsInUse(
    deps.db,
    rows.map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.name, id: row.id }),
    (row) => view(row, inUse.has(row.id)),
  );
}

export function createDestination(deps: Deps, session: Session, input: DestinationInput) {
  return createDestinationAs(deps, { type: "user", id: session.userId }, input);
}

export async function createDestinationAs(deps: Deps, actor: Actor, input: DestinationInput) {
  const now = deps.now();
  const id = newId("dst_", now);
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const { "storageDestinations.max": max } = await readSettings(tx, ["storageDestinations.max"]);
      const [existing] = await tx.select({ total: count() }).from(storageDestinations);
      if ((existing?.total ?? 0) >= max) {
        throw new AppError("storage_destination_limit", defineMessage("the instance has {max} destinations"), {
          max,
        });
      }
      const [row] = await tx
        .insert(storageDestinations)
        .values({
          id,
          name: input.name,
          provider: "s3",
          config: input.config,
          secretsEnc: await deps.secrets.seal(tx, "instance", JSON.stringify(input.secrets), secretsAad(id)),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await recordInstanceEvent(tx, actor, "storage_destination.created", now, {
        id,
        name: input.name,
      });
      return view(row as DestinationRow, false);
    });
  } catch (error) {
    throw isUniqueViolation(error) ? nameTaken(input.name) : error;
  }
}

type DestinationChanges = {
  name?: string | undefined;
  config?: S3ConfigValue | undefined;
  secrets?: S3SecretsValue | undefined;
};

export function updateDestination(deps: Deps, session: Session, id: string, input: DestinationChanges) {
  return updateDestinationAs(deps, { type: "user", id: session.userId }, id, input);
}

export async function updateDestinationAs(deps: Deps, actor: Actor, id: string, input: DestinationChanges) {
  const now = deps.now();
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const row = await findRow(tx, id, true);
      const [updated] = await tx
        .update(storageDestinations)
        .set({
          ...(input.name ? { name: input.name } : {}),
          ...(input.config ? { config: input.config } : {}),
          ...(input.secrets
            ? { secretsEnc: await deps.secrets.seal(tx, "instance", JSON.stringify(input.secrets), secretsAad(id)) }
            : {}),
          version: input.config || input.secrets ? row.version + 1 : row.version,
          updatedAt: now,
        })
        .where(eq(storageDestinations.id, id))
        .returning();
      await recordInstanceEvent(tx, actor, "storage_destination.updated", now, {
        id,
        fields: Object.keys(input).filter((key) => input[key as keyof typeof input] !== undefined),
      });
      return view(updated as DestinationRow, (await destinationsInUse(tx, [id])).has(id));
    });
  } catch (error) {
    throw isUniqueViolation(error) && input.name ? nameTaken(input.name) : error;
  }
}

export async function deleteDestination(deps: Deps, session: Session, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx: Tx) => {
    const row = await findRow(tx, id, true);
    await tx
      .select({ id: instanceBackupCopies.instanceBackupId })
      .from(instanceBackupCopies)
      .where(eq(instanceBackupCopies.storageDestinationId, id))
      .for("update");
    if ((await destinationsInUse(tx, [id])).has(id)) {
      throw new AppError(
        "storage_destination_in_use",
        defineMessage("the destination {name} keeps copies of backups, receives new ones or holds exports and imports"),
        { name: row.name },
      );
    }
    await tx
      .delete(instanceBackupCopies)
      .where(
        and(
          eq(instanceBackupCopies.storageDestinationId, id),
          notInArray(instanceBackupCopies.status, LIVE_COPY_STATUSES),
        ),
      );
    await tx.delete(storageDestinations).where(eq(storageDestinations.id, id));
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "storage_destination.deleted", now, {
      id,
      name: row.name,
    });
  });
  return { status: true as const };
}

export async function openDestination(deps: Deps, db: Executor, id: string): Promise<ObjectStore> {
  const row = await findRow(db, id);
  const secrets = S3Secrets.parse(
    JSON.parse(await deps.secrets.open(db, "instance", row.secretsEnc ?? "", secretsAad(row.id))),
  );
  const settings = await readSettings(db, [
    "storageDestinations.allowPrivateAddresses",
    "storageDestinations.requestTimeoutSeconds",
  ]);
  return openS3Store(
    deps.outbound,
    S3Config.parse(row.config),
    secrets,
    {
      allowPrivate: settings["storageDestinations.allowPrivateAddresses"],
      timeoutMs: settings["storageDestinations.requestTimeoutSeconds"] * 1000,
    },
    deps.now,
  );
}

type Step = "connect" | "write" | "list" | "read" | "delete";

export async function testDestination(deps: Deps, id: string) {
  const row = await findRow(deps.db, id);
  const key = `${PROBE_FOLDER}/${randomBytes(12).toString("hex")}`;
  const body = randomBytes(32);
  let step: Step = "connect";
  let message: string | null = null;
  try {
    const store = await openDestination(deps, deps.db, id);
    step = "write";
    await store.putBytes(key, body);
    step = "list";
    if (!(await store.list(key)).some((entry) => entry.key === key)) {
      throw new Error("the object written is not in the listing");
    }
    step = "read";
    if (!Buffer.from(await store.read(key)).equals(body)) {
      throw new Error("the object read back is different");
    }
    step = "delete";
    await store.remove(key);
  } catch (error) {
    message = messageOf(error);
  }
  const ok = message === null;
  await deps.db
    .update(storageDestinations)
    .set({
      lastTestAt: deps.now(),
      lastTestKind: "delivery",
      lastTestOk: ok,
      lastTestVersion: row.version,
      lastTestFailedStep: ok ? null : step,
      lastTestMessage: message,
    })
    .where(eq(storageDestinations.id, id));
  if (!ok) {
    throw new AppError("storage_destination_unreachable", defineMessage("the {step} step failed: {message}"), {
      step,
      message: message ?? "",
    });
  }
  return view(await findRow(deps.db, id), (await destinationsInUse(deps.db, [id])).has(id));
}

export async function existingDestinationIds(db: Executor, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) {
    return [];
  }
  const rows = await db
    .select({ id: storageDestinations.id })
    .from(storageDestinations)
    .where(inArray(storageDestinations.id, [...ids]));
  return rows.map((row) => row.id);
}
