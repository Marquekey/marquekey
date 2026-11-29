import { isOfflineAt, type UsageProfile, usageAt } from "@marquekey/platform/simulator/simulator.contract";
import { MarquekeyError } from "@marquekey/sdk";
import { activateOffline, deactivateOffline, refreshOffline } from "../activations/activations.offline.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { type Bridge, heartbeat, type SimulatedInstance, startInstance } from "./simulator.instance.ts";

export interface ScenarioContext {
  deps: Deps;
  principal: Principal;
  bridge: Bridge;
  licenseId: string;
  licenseKey: string;
  productId: string;
  publicKey: string;
  usageKey: string | null;
  profile: UsageProfile;
  instances: number;
  rounds: number;
  roundMs: number;
  concurrency: number;
  isCancelled: () => Promise<boolean>;
  remember: (outcome: Outcome) => Promise<void>;
  pause: (ms: number) => Promise<void>;
}

export interface Outcome {
  accepted: number;
  rejected: number;
  errors: Record<string, number>;
  states: Record<string, number>;
  rounds: number;
  failure: string | null;
  held: SimulatedInstance[];
  offline: { instance: SimulatedInstance; activationId: string }[];
}

export function emptyOutcome(): Outcome {
  return { accepted: 0, rejected: 0, errors: {}, states: {}, rounds: 0, failure: null, held: [], offline: [] };
}

export function codeOf(error: unknown): string {
  return error instanceof MarquekeyError || error instanceof AppError ? error.code : "internal_error";
}

function count(into: Record<string, number>, key: string) {
  into[key] = (into[key] ?? 0) + 1;
}

export async function inChunks<T>(items: readonly T[], size: number, work: (item: T, index: number) => Promise<void>) {
  for (let from = 0; from < items.length; from += size) {
    await Promise.all(items.slice(from, from + size).map((item, offset) => work(item, from + offset)));
  }
}

function reject(outcome: Outcome, error: unknown) {
  outcome.rejected += 1;
  count(outcome.errors, codeOf(error));
}

async function fleetOf(ctx: ScenarioContext): Promise<SimulatedInstance[]> {
  return Promise.all(
    Array.from({ length: ctx.instances }, () => startInstance(ctx.productId, ctx.publicKey, ctx.deps.now)),
  );
}

async function activateAll(ctx: ScenarioContext, outcome: Outcome): Promise<void> {
  const fleet = await fleetOf(ctx);
  await inChunks(fleet, ctx.concurrency, async (instance) => {
    try {
      await instance.license.activate(ctx.licenseKey);
      outcome.accepted += 1;
      outcome.held.push(instance);
    } catch (error) {
      reject(outcome, error);
      instance.license.close();
    }
  });
  await ctx.remember(outcome);
}

function tally(outcome: Outcome) {
  outcome.states = {};
  for (const instance of outcome.held) {
    count(outcome.states, instance.license.state);
  }
}

export async function runActivate(ctx: ScenarioContext, outcome: Outcome): Promise<void> {
  await activateAll(ctx, outcome);
  tally(outcome);
}

async function round(ctx: ScenarioContext, outcome: Outcome, day: number): Promise<void> {
  const value = usageAt(ctx.profile, day);
  const usage = ctx.usageKey !== null && value !== null ? { [ctx.usageKey]: value } : {};
  await inChunks(outcome.held, ctx.concurrency, async (instance) => {
    if (isOfflineAt(ctx.profile, day)) {
      return;
    }
    try {
      await instance.license.refresh();
      const status = await heartbeat(ctx.bridge, instance, ctx.deps.now(), usage);
      if (status !== 200) {
        count(outcome.errors, `http_${status}`);
      }
    } catch (error) {
      count(outcome.errors, codeOf(error));
    }
  });
}

export async function runSteady(ctx: ScenarioContext, outcome: Outcome): Promise<void> {
  await activateAll(ctx, outcome);
  for (let day = 1; day <= ctx.rounds; day++) {
    if (await ctx.isCancelled()) {
      break;
    }
    await round(ctx, outcome, day);
    outcome.rounds = day;
    if (day < ctx.rounds) {
      await ctx.pause(ctx.roundMs);
    }
  }
  tally(outcome);
}

const STABLE_STATES = new Set(["valid", "grace"]);

export async function runServerDown(ctx: ScenarioContext, outcome: Outcome): Promise<void> {
  await activateAll(ctx, outcome);
  ctx.bridge.isDown = true;
  try {
    await inChunks(outcome.held, ctx.concurrency, async (instance) => {
      await instance.license.refresh().catch(() => null);
    });
  } finally {
    ctx.bridge.isDown = false;
  }
  outcome.rounds = 1;
  tally(outcome);
  if (Object.keys(outcome.states).some((state) => !STABLE_STATES.has(state))) {
    outcome.failure = "state_changed";
  }
}

export async function runOffline(ctx: ScenarioContext, outcome: Outcome): Promise<void> {
  const { deps, principal, licenseId, bridge } = ctx;
  const fleet = await fleetOf(ctx);
  await inChunks(fleet, ctx.concurrency, async (instance) => {
    try {
      const request = await instance.license.offlineRequest("activation", { key: ctx.licenseKey });
      const issued = await bridge.measure(() => activateOffline(deps, principal, licenseId, { text: request }));
      await instance.license.installBundle(issued.body.bundle);
      outcome.accepted += 1;
      outcome.held.push(instance);
      outcome.offline.push({ instance, activationId: issued.body.activationId });
    } catch (error) {
      reject(outcome, error);
      instance.license.close();
    }
  });
  await ctx.remember(outcome);
  await inChunks(outcome.offline, ctx.concurrency, async ({ instance, activationId }) => {
    try {
      const request = await instance.license.offlineRequest("refresh");
      const refreshed = await bridge.measure(() => refreshOffline(deps, principal, activationId, { text: request }));
      await instance.license.installBundle(refreshed.bundle);
    } catch (error) {
      count(outcome.errors, codeOf(error));
    }
  });
  outcome.rounds = 1;
  tally(outcome);
}

export async function deactivateOfflineFleet(ctx: ScenarioContext, outcome: Outcome): Promise<number> {
  let done = 0;
  await inChunks(outcome.offline, ctx.concurrency, async ({ instance, activationId }) => {
    try {
      const request = await instance.license.offlineRequest("deactivation");
      await ctx.bridge.measure(() => deactivateOffline(ctx.deps, ctx.principal, activationId, request));
      done += 1;
    } catch (error) {
      count(outcome.errors, codeOf(error));
    }
  });
  return done;
}

export async function deactivateOnlineFleet(ctx: ScenarioContext, outcome: Outcome): Promise<number> {
  let done = 0;
  await inChunks(outcome.held, ctx.concurrency, async (instance) => {
    try {
      await instance.license.deactivate();
      done += 1;
    } catch (error) {
      count(outcome.errors, codeOf(error));
    }
  });
  return done;
}
