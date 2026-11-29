import { simulatorRuns } from "@marquekey/db/simulator";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import {
  OPEN_SIMULATOR_STATUSES,
  parseUsageProfile,
  type SimulatorScenario,
} from "@marquekey/platform/simulator/simulator.contract";
import { and, eq, inArray, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { assertLicenseServes } from "../licenses/licenses.documents.ts";
import { isCurrentKey } from "../licenses/licenses.keys.ts";
import { ownedLicense } from "../licenses/licenses.view.ts";

export const SIMULATOR_CHANNEL = "simulator_runs";

export type RunRow = typeof simulatorRuns.$inferSelect;

const RUNS_ORDER: Keyset = { sort: simulatorRuns.createdAt, id: simulatorRuns.id, direction: "desc" };

export function keyAad(row: Pick<RunRow, "vendorId" | "id">): string {
  return `simulator_runs:${row.vendorId}:${row.id}`;
}

function testOnly(principal: Principal) {
  if (principal.mode !== "test") {
    throw new AppError("test_mode_only", defineMessage("the simulator only works in test mode"));
  }
}

function notFound() {
  return new AppError("not_found", defineMessage("simulator run not found"));
}

export function runView(row: RunRow) {
  return {
    id: row.id,
    productId: row.productId,
    licenseId: row.licenseId,
    scenario: row.scenario,
    instances: row.instances,
    minutes: row.minutes,
    usageProfile: row.usageProfile,
    status: row.status,
    cancelRequested: row.cancelRequestedAt !== null,
    summary: row.summary,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}

function visibleRuns(principal: Principal) {
  const ids = principal.productIds;
  return and(
    eq(simulatorRuns.vendorId, principal.vendorId),
    eq(simulatorRuns.mode, principal.mode),
    resellerMatches(simulatorRuns.resellerId, principal),
    ids ? inArray(simulatorRuns.productId, [...ids]) : undefined,
  );
}

export interface NewRun {
  licenseId: string;
  licenseKey: string;
  scenario: SimulatorScenario;
  instances: number;
  minutes: number;
  usageProfile: string;
}

function outOfRange(field: string) {
  return new AppError(
    "invalid_request",
    defineMessage("{field} is above what this account allows"),
    { field },
    { field, setting: field },
  );
}

export async function createRun(deps: Deps, principal: Principal, input: NewRun) {
  testOnly(principal);
  if (parseUsageProfile(input.usageProfile) === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("the usage profile is not valid"),
      {},
      { field: "usageProfile" },
    );
  }
  const caps = await readVendorSettings(deps.db, principal.vendorId, [
    "simulator.maxInstances",
    "simulator.maxMinutes",
  ]);
  if (input.instances > caps["simulator.maxInstances"]) {
    throw outOfRange("instances");
  }
  if (input.minutes > caps["simulator.maxMinutes"]) {
    throw outOfRange("minutes");
  }
  const now = deps.now();
  try {
    const row = await deps.db.transaction(async (tx) => {
      const license = await ownedLicense(tx, principal, input.licenseId);
      assertLicenseServes(license, now);
      if (!(await isCurrentKey(tx, license, hashLicenseKey(input.licenseKey)))) {
        throw new AppError("invalid_license_key", defineMessage("the license key is not valid"));
      }
      const id = newId("sim_", now);
      const row: typeof simulatorRuns.$inferInsert = {
        id,
        vendorId: license.vendorId,
        productId: license.productId,
        mode: license.mode,
        resellerId: license.resellerId,
        licenseId: license.id,
        actorId: principal.userId,
        scenario: input.scenario,
        instances: input.instances,
        minutes: input.minutes,
        usageProfile: input.usageProfile,
        status: "queued",
        licenseKeyEnc: await deps.secrets.seal(
          tx,
          { vendorId: license.vendorId },
          input.licenseKey,
          keyAad({ vendorId: license.vendorId, id }),
        ),
        createdAt: now,
      };
      const [created] = await tx.insert(simulatorRuns).values(row).returning();
      if (!created) {
        throw new Error("the simulator run was not inserted");
      }
      await recordEvent(tx, principalActor(principal), {
        action: "simulator.started",
        vendorId: created.vendorId,
        productId: created.productId,
        mode: created.mode,
        licenseId: created.licenseId,
        resellerId: created.resellerId,
        at: now,
        data: { runId: id, licenseId: created.licenseId, scenario: input.scenario, instances: input.instances },
      });
      await tx.execute(sql`select pg_notify(${SIMULATOR_CHANNEL}, ${id})`);
      return created;
    });
    return runView(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("simulator_run_active", defineMessage("a simulator run is already in progress"));
    }
    throw error;
  }
}

export async function getRun(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(simulatorRuns)
    .where(and(visibleRuns(principal), eq(simulatorRuns.id, id)));
  if (!row) {
    throw notFound();
  }
  return runView(row);
}

export async function listRuns(deps: Deps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "sim_");
  const rows = await deps.db
    .select()
    .from(simulatorRuns)
    .where(and(visibleRuns(principal), afterPosition(window, RUNS_ORDER)))
    .orderBy(...orderOf(RUNS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), runView);
}

export async function cancelRun(deps: Deps, principal: Principal, id: string) {
  testOnly(principal);
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(simulatorRuns)
      .where(and(visibleRuns(principal), eq(simulatorRuns.id, id)))
      .for("update");
    if (!found) {
      throw notFound();
    }
    if (!(OPEN_SIMULATOR_STATUSES as readonly string[]).includes(found.status)) {
      throw new AppError("simulator_run_finished", defineMessage("the simulator run already ended"));
    }
    if (found.status === "queued") {
      const summary = {
        accepted: 0,
        rejected: 0,
        errors: {},
        states: {},
        rounds: 0,
        calls: 0,
        latencyMs: { p50: 0, p95: 0, max: 0 },
        deactivated: 0,
        usageKey: null,
        failure: null,
      };
      const [cancelled] = await tx
        .update(simulatorRuns)
        .set({ status: "cancelled", cancelRequestedAt: now, endedAt: now, licenseKeyEnc: null, summary })
        .where(and(eq(simulatorRuns.vendorId, found.vendorId), eq(simulatorRuns.id, found.id)))
        .returning();
      await recordEvent(tx, principalActor(principal), {
        action: "simulator.ended",
        vendorId: found.vendorId,
        productId: found.productId,
        mode: found.mode,
        licenseId: found.licenseId,
        resellerId: found.resellerId,
        at: now,
        data: { runId: found.id, status: "cancelled", accepted: 0, rejected: 0 },
      });
      return cancelled ?? found;
    }
    const [requested] = await tx
      .update(simulatorRuns)
      .set({ cancelRequestedAt: now })
      .where(and(eq(simulatorRuns.vendorId, found.vendorId), eq(simulatorRuns.id, found.id)))
      .returning();
    return requested ?? found;
  });
  return runView(row);
}
