import type { Mode } from "@marquekey/contracts/primitives";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { planEntitlements } from "@marquekey/db/plans";
import { simulatorRuns } from "@marquekey/db/simulator";
import {
  parseUsageProfile,
  type SimulatorStatus,
  type SimulatorSummary,
} from "@marquekey/platform/simulator/simulator.contract";
import { SECONDS } from "@marquekey/platform/time";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { deactivateActivation } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { productSrc } from "../product-hosts/product-hosts.service.ts";
import { productForDocument } from "../products/products.service.ts";
import { currentRoot, modeOf as productMode } from "../trust/trust.service.ts";
import { Bridge } from "./simulator.instance.ts";
import {
  codeOf,
  deactivateOfflineFleet,
  deactivateOnlineFleet,
  emptyOutcome,
  type Outcome,
  runActivate,
  runOffline,
  runServerDown,
  runSteady,
  type ScenarioContext,
} from "./simulator.scenarios.ts";
import { keyAad, type RunRow } from "./simulator.service.ts";

export interface RunHost {
  forward: (request: Request, runId: string) => Promise<Response>;
  wait: (ms: number) => Promise<void>;
}

const CANCEL_SLICE_MS = 2_000;

export function principalOf(row: RunRow): Principal {
  return {
    vendorId: row.vendorId,
    mode: row.mode as Mode,
    resellerId: row.resellerId,
    credentialKind: "cookie",
    userId: row.actorId,
    role: null,
    breakGlass: null,
    apiKey: null,
    session: null,
    productIds: null,
    grants: null,
  };
}

function percentile(sorted: number[], fraction: number): number {
  return sorted.length === 0
    ? 0
    : Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0);
}

function latencySummary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: percentile(sorted, 1) };
}

async function usageKeyOf(deps: Deps, row: RunRow): Promise<string | null> {
  const [license] = await deps.db
    .select({ planId: licenses.planId })
    .from(licenses)
    .where(and(eq(licenses.vendorId, row.vendorId), eq(licenses.id, row.licenseId)));
  if (!license) {
    return null;
  }
  const [limit] = await deps.db
    .select({ key: planEntitlements.key })
    .from(planEntitlements)
    .where(
      and(
        eq(planEntitlements.vendorId, row.vendorId),
        eq(planEntitlements.planId, license.planId),
        eq(planEntitlements.kind, "limit"),
      ),
    )
    .orderBy(asc(planEntitlements.key))
    .limit(1);
  return limit?.key ?? null;
}

async function publicKeyOf(deps: Deps, row: RunRow): Promise<string> {
  const scope = { vendorId: row.vendorId, productId: row.productId, mode: "test" as const };
  const mode = await productMode(deps.db, scope, "none");
  const root = await currentRoot(deps.db, scope, mode);
  if (!root) {
    throw new Error("the product has no root in test mode");
  }
  return root.publicKey;
}

async function isCancelled(deps: Deps, id: string): Promise<boolean> {
  const [row] = await deps.db
    .select({ cancelRequestedAt: simulatorRuns.cancelRequestedAt })
    .from(simulatorRuns)
    .where(eq(simulatorRuns.id, id));
  return row?.cancelRequestedAt != null;
}

export async function releaseActivations(deps: Deps, row: RunRow, ids: string[]): Promise<number> {
  if (ids.length === 0) {
    return 0;
  }
  return deps.db.transaction(async (tx) => {
    const open = await tx
      .select()
      .from(activations)
      .where(
        and(eq(activations.vendorId, row.vendorId), inArray(activations.id, ids), eq(activations.status, "active")),
      )
      .for("update");
    let released = 0;
    for (const activation of open) {
      const done = await deactivateActivation(tx, activation, {
        actor: { type: "user", id: row.actorId },
        via: "instance",
        at: deps.now(),
      });
      released += done === null ? 0 : 1;
    }
    return released;
  });
}

async function activationIdsOf(outcome: Outcome): Promise<string[]> {
  const ids = new Set(outcome.offline.map((item) => item.activationId));
  for (const instance of outcome.held) {
    const stored = JSON.parse((await instance.storage.read())?.data ?? "{}") as { activationId?: string };
    if (stored.activationId !== undefined) {
      ids.add(stored.activationId);
    }
  }
  return [...ids];
}

export async function finishRun(
  deps: Deps,
  row: RunRow,
  status: SimulatorStatus,
  summary: SimulatorSummary,
): Promise<void> {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await tx
      .update(simulatorRuns)
      .set({ status, summary, licenseKeyEnc: null, endedAt: now })
      .where(and(eq(simulatorRuns.vendorId, row.vendorId), eq(simulatorRuns.id, row.id)));
    await recordEvent(
      tx,
      { type: "user", id: row.actorId },
      {
        action: "simulator.ended",
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        licenseId: row.licenseId,
        resellerId: row.resellerId,
        at: now,
        data: { runId: row.id, status, accepted: summary.accepted, rejected: summary.rejected },
      },
    );
  });
}

function failedSummary(failure: string): SimulatorSummary {
  return {
    accepted: 0,
    rejected: 0,
    errors: {},
    states: {},
    rounds: 0,
    calls: 0,
    latencyMs: { p50: 0, p95: 0, max: 0 },
    deactivated: 0,
    usageKey: null,
    failure,
  };
}

async function serverOrigins(deps: Deps, row: RunRow): Promise<string[]> {
  const product = await productForDocument(deps.db, row.vendorId, row.productId);
  const src = product === null ? deps.config.MARQUEKEY_PUBLIC_URL : await productSrc(deps, product, "test");
  return [new URL(src).origin, new URL(deps.config.MARQUEKEY_PUBLIC_URL).origin];
}

export async function executeRun(deps: Deps, host: RunHost, row: RunRow): Promise<SimulatorStatus> {
  const bridge = new Bridge((request) => host.forward(request, row.id), await serverOrigins(deps, row));
  const outcome = emptyOutcome();
  let usageKey: string | null = null;
  let context: ScenarioContext | null = null;
  let deactivated = 0;
  let failure: string | null = null;
  try {
    const settings = await readSettings(deps.db, ["simulator.roundSeconds", "simulator.concurrency"]);
    const profile = parseUsageProfile(row.usageProfile);
    if (profile === null || row.licenseKeyEnc === null) {
      throw new Error("the run is incomplete");
    }
    usageKey = await usageKeyOf(deps, row);
    const roundMs = settings["simulator.roundSeconds"] * 1000;
    context = {
      deps,
      principal: principalOf(row),
      bridge,
      licenseId: row.licenseId,
      licenseKey: await deps.secrets.open(deps.db, { vendorId: row.vendorId }, row.licenseKeyEnc, keyAad(row)),
      productId: row.productId,
      publicKey: await publicKeyOf(deps, row),
      usageKey,
      profile,
      instances: row.instances,
      rounds: Math.max(1, Math.floor((row.minutes * SECONDS.minute * 1000) / roundMs)),
      roundMs,
      concurrency: settings["simulator.concurrency"],
      isCancelled: () => isCancelled(deps, row.id),
      remember: async (current) => {
        await deps.db
          .update(simulatorRuns)
          .set({ activationIds: await activationIdsOf(current) })
          .where(and(eq(simulatorRuns.vendorId, row.vendorId), eq(simulatorRuns.id, row.id)));
      },
      pause: async (ms) => {
        for (let left = ms; left > 0 && !(await isCancelled(deps, row.id)); left -= CANCEL_SLICE_MS) {
          await host.wait(Math.min(left, CANCEL_SLICE_MS));
        }
      },
    };
    bridge.install();
    const scenarios = { activate: runActivate, steady: runSteady, offline: runOffline, server_down: runServerDown };
    await scenarios[row.scenario](context, outcome);
  } catch (error) {
    failure = codeOf(error);
    deps.log("simulator.run_failed", { runId: row.id, ...failureOf(error) });
  } finally {
    bridge.isDown = false;
    if (context !== null) {
      deactivated =
        row.scenario === "offline"
          ? await deactivateOfflineFleet(context, outcome).catch(() => 0)
          : await deactivateOnlineFleet(context, outcome).catch(() => 0);
    }
    bridge.restore();
    for (const instance of outcome.held) {
      instance.license.close();
    }
  }
  const ids = await activationIdsOf(outcome).catch(() => []);
  deactivated += await releaseActivations(deps, row, ids).catch(() => 0);
  const wasCancelled = await isCancelled(deps, row.id);
  const summary: SimulatorSummary = {
    accepted: outcome.accepted,
    rejected: outcome.rejected,
    errors: outcome.errors,
    states: outcome.states,
    rounds: outcome.rounds,
    calls: bridge.stats.calls,
    latencyMs: latencySummary(bridge.stats.latenciesMs),
    deactivated,
    usageKey,
    failure: failure ?? outcome.failure,
  };
  let status: SimulatorStatus = "completed";
  if (summary.failure !== null) {
    status = "failed";
  } else if (wasCancelled) {
    status = "cancelled";
  }
  await finishRun(deps, row, status, summary);
  return status;
}

async function claimNextRun(deps: Deps): Promise<RunRow | null> {
  return deps.db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(simulatorRuns)
      .where(eq(simulatorRuns.status, "queued"))
      .orderBy(asc(simulatorRuns.createdAt), asc(simulatorRuns.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) {
      return null;
    }
    const [started] = await tx
      .update(simulatorRuns)
      .set({ status: "running", startedAt: deps.now() })
      .where(and(eq(simulatorRuns.vendorId, next.vendorId), eq(simulatorRuns.id, next.id)))
      .returning();
    return started ?? null;
  });
}

export async function closeStaleRuns(deps: Deps): Promise<number> {
  const { "simulator.staleGraceSeconds": grace } = await readSettings(deps.db, ["simulator.staleGraceSeconds"]);
  const open = await deps.db
    .select()
    .from(simulatorRuns)
    .where(and(eq(simulatorRuns.status, "running"), lt(simulatorRuns.startedAt, deps.now())));
  let closed = 0;
  for (const row of open) {
    const limitMs = (row.minutes * SECONDS.minute + grace) * 1000;
    if (row.startedAt === null || deps.now().getTime() - row.startedAt.getTime() < limitMs) {
      continue;
    }
    const released = await releaseActivations(deps, row, row.activationIds).catch(() => 0);
    await finishRun(deps, row, "failed", { ...failedSummary("interrupted"), deactivated: released });
    closed += 1;
  }
  return closed;
}

let isRunning = false;

export async function runQueuedSimulations(deps: Deps, host: RunHost): Promise<number> {
  if (isRunning) {
    return 0;
  }
  isRunning = true;
  try {
    await closeStaleRuns(deps);
    let ran = 0;
    for (let row = await claimNextRun(deps); row !== null; row = await claimNextRun(deps)) {
      await executeRun(deps, host, row);
      ran += 1;
    }
    return ran;
  } finally {
    isRunning = false;
  }
}
