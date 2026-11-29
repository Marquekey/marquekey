import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, jsonLine } from "../conformance/compare.ts";
import { Session, scriptCommand, type VerifierCommand } from "../conformance/runner.ts";
import type { ConformanceVector, VectorKind } from "../conformance/types.ts";
import { type Corpus, type Input, loadCorpus } from "./differential.corpus.ts";
import { applyMutation, type Mutation, mutationsFor } from "./differential.mutate.ts";
import { Random } from "./differential.random.ts";

export const VECTORS_DIR = join(import.meta.dirname, "../vectors/v1");
const GO_MODULE = join(import.meta.dirname, "../../sdk-go/format");
const TS_ADAPTER = join(import.meta.dirname, "../bin/format-verify-cli.ts");
const NOBLE_ADAPTER = join(import.meta.dirname, "../conformance/fixtures/noble-adapter.ts");
const BATCH = 64;
const REPLY_TIMEOUT_MS = 30_000;
const MAX_STEPS = 3;
const EXTRA_STEPS_CHANCE = 0.35;
const MAX_REPORTED = 20;
const PROGRESS_EVERY = 10_000;
const DEFAULT_COUNT = 1000;
const KIND_WEIGHTS: readonly VectorKind[] = [
  ...Array<VectorKind>(10).fill("bundle"),
  ...Array<VectorKind>(4).fill("request"),
  ...Array<VectorKind>(2).fill("canon"),
  ...Array<VectorKind>(2).fill("revocation"),
  ...Array<VectorKind>(2).fill("composite"),
];

export interface Both<T> {
  ts: T;
  go: T;
}

export interface Builds<T> {
  standard: T;
  devRoot: T;
}

export interface DifferentialOptions extends Builds<Both<VerifierCommand>> {
  count: number;
  seed: string;
  start?: number;
  keepGoing?: boolean;
  log?: (line: string) => void;
}

interface Step {
  mutation: Mutation;
  seed: string;
}

interface Case {
  iteration: number;
  vector: ConformanceVector;
  steps: Step[];
  line: string;
}

export interface Difference {
  seed: string;
  iteration: number;
  vector: string;
  steps: Mutation[];
  line: string;
  ts: string;
  go: string;
  alone: boolean;
}

export interface DifferentialReport {
  count: number;
  elapsedMs: number;
  outcomes: Record<string, number>;
  warnings: Record<string, number>;
  mutations: Record<string, number>;
  differing: number;
  differences: Difference[];
}

type Replies = (string | undefined)[];

function stepsOf(random: Random, vector: ConformanceVector): Step[] {
  const count = 1 + (random.chance(EXTRA_STEPS_CHANCE) ? 1 + random.int(MAX_STEPS - 1) : 0);
  const available = mutationsFor(vector.kind);
  return Array.from({ length: count }, (_, index) => ({
    mutation: random.pick(available),
    seed: random.derive(String(index)),
  }));
}

async function caseWith(corpus: Corpus, iteration: number, vector: ConformanceVector, steps: Step[]): Promise<Case> {
  let input = structuredClone(vector.input) as Input;
  for (const step of steps) {
    input = await applyMutation(vector.kind, input, step.mutation, new Random(step.seed), corpus);
  }
  return { iteration, vector, steps, line: jsonLine({ id: `d${iteration}`, kind: vector.kind, input }) };
}

export function caseOf(corpus: Corpus, seed: string, iteration: number): Promise<Case> {
  const random = new Random(`${seed}#${iteration}`);
  const kind = random.pick(KIND_WEIGHTS);
  const vector = random.pick(corpus.vectors.filter((candidate) => candidate.kind === kind));
  return caseWith(corpus, iteration, vector, stepsOf(random, vector));
}

function parsed(reply: string | undefined, id: string): Record<string, unknown> | undefined {
  if (reply === undefined) {
    return undefined;
  }
  try {
    const value = JSON.parse(reply) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return undefined;
    }
    const outcome = value as Record<string, unknown>;
    return outcome.id === id && outcome.result !== "crash" ? outcome : undefined;
  } catch {
    return undefined;
  }
}

function agree(id: string, ts: string | undefined, go: string | undefined): boolean {
  const left = parsed(ts, id);
  const right = parsed(go, id);
  return (
    left !== undefined && right !== undefined && JSON.stringify(canonical(left)) === JSON.stringify(canonical(right))
  );
}

function count(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function outcomeKey(id: string, reply: string | undefined): string {
  const outcome = parsed(reply, id);
  if (outcome === undefined) {
    return reply === undefined ? "no-reply" : "invalid-reply";
  }
  const detail = [outcome.code ?? outcome.reason, outcome.cause].filter((part) => part !== undefined).join("/");
  return detail === "" ? String(outcome.result) : `${String(outcome.result)}:${detail}`;
}

function record(report: DifferentialReport, id: string, reply: string | undefined, steps: Step[]): void {
  const outcome = parsed(reply, id) ?? {};
  count(report.outcomes, outcomeKey(id, reply));
  for (const warning of Array.isArray(outcome.warnings) ? outcome.warnings : []) {
    count(report.warnings, String(warning));
  }
  for (const step of steps) {
    count(report.mutations, step.mutation);
  }
}

async function ask(sessions: Both<Session>, lines: string[]): Promise<Both<Replies>> {
  const padded = async (session: Session): Promise<Replies> => {
    const { replies } = await session.exchangeMany(lines, REPLY_TIMEOUT_MS);
    return lines.map((_, index) => replies[index]);
  };
  const [ts, go] = await Promise.all([padded(sessions.ts), padded(sessions.go)]);
  return { ts, go };
}

function subsetsBySize(length: number): number[][] {
  const subsets: number[][] = [];
  for (let mask = 1; mask < 1 << length; mask++) {
    subsets.push([...Array(length).keys()].filter((index) => (mask & (1 << index)) !== 0));
  }
  return subsets.sort((a, b) => a.length - b.length);
}

function differenceOf(seed: string, found: Case, steps: Step[], line: string, replies: Both<string | undefined>) {
  return {
    seed,
    iteration: found.iteration,
    vector: found.vector.id,
    steps: steps.map((step) => step.mutation),
    line,
    ts: replies.ts ?? "<no reply>",
    go: replies.go ?? "<no reply>",
  };
}

async function minimize(corpus: Corpus, sessions: Both<Session>, found: Case, seed: string): Promise<Difference> {
  for (const subset of subsetsBySize(found.steps.length)) {
    const steps = subset.map((index) => found.steps[index] as Step);
    const candidate = await caseWith(corpus, found.iteration, found.vector, steps);
    const { ts, go } = await ask(sessions, [candidate.line]);
    if (!agree(`d${found.iteration}`, ts[0], go[0])) {
      return { ...differenceOf(seed, found, steps, candidate.line, { ts: ts[0], go: go[0] }), alone: true };
    }
  }
  throw new Error(`differential: iteration ${found.iteration} stopped differing on replay`);
}

interface Run {
  corpus: Corpus;
  report: DifferentialReport;
  seed: string;
  seen: Set<string>;
}

async function runBatch(run: Run, sessions: Both<Session>, cases: Case[]): Promise<void> {
  if (cases.length === 0) {
    return;
  }
  const replies = await ask(
    sessions,
    cases.map((item) => item.line),
  );
  for (const [index, item] of cases.entries()) {
    const id = `d${item.iteration}`;
    const batched = { ts: replies.ts[index], go: replies.go[index] };
    record(run.report, id, batched.ts, item.steps);
    if (agree(id, batched.ts, batched.go)) {
      continue;
    }
    run.report.differing += 1;
    const key = `${item.vector.id}|${outcomeKey(id, batched.ts)}|${outcomeKey(id, batched.go)}`;
    if (run.seen.has(key) || run.report.differences.length >= MAX_REPORTED) {
      continue;
    }
    run.seen.add(key);
    const alone = await ask(sessions, [item.line]);
    run.report.differences.push(
      agree(id, alone.ts[0], alone.go[0])
        ? { ...differenceOf(run.seed, item, item.steps, item.line, batched), alone: false }
        : await minimize(run.corpus, sessions, item, run.seed),
    );
  }
}

function sessionsOf(commands: Both<VerifierCommand>): Both<Session> {
  return { ts: new Session(commands.ts), go: new Session(commands.go) };
}

export async function runDifferential(options: DifferentialOptions): Promise<DifferentialReport> {
  const started = Date.now();
  const report: DifferentialReport = {
    count: 0,
    elapsedMs: 0,
    outcomes: {},
    warnings: {},
    mutations: {},
    differing: 0,
    differences: [],
  };
  const run: Run = { corpus: await loadCorpus(VECTORS_DIR), report, seed: options.seed, seen: new Set() };
  const standard = sessionsOf(options.standard);
  const devRoot = sessionsOf(options.devRoot);
  const first = options.start ?? 0;
  const proceed = (offset: number) => offset < options.count && (options.keepGoing === true || report.differing === 0);
  try {
    for (let offset = 0; proceed(offset); offset += BATCH) {
      const size = Math.min(BATCH, options.count - offset);
      const cases = await Promise.all(
        Array.from({ length: size }, (_, index) => caseOf(run.corpus, options.seed, first + offset + index)),
      );
      await runBatch(
        run,
        standard,
        cases.filter((item) => item.vector.build !== "dev-root"),
      );
      await runBatch(
        run,
        devRoot,
        cases.filter((item) => item.vector.build === "dev-root"),
      );
      const before = report.count;
      report.count += size;
      if (Math.floor(report.count / PROGRESS_EVERY) > Math.floor(before / PROGRESS_EVERY)) {
        options.log?.(`differential: ${report.count} inputs, ${Math.round((Date.now() - started) / 1000)} s`);
      }
    }
  } finally {
    for (const session of [standard.ts, standard.go, devRoot.ts, devRoot.go]) {
      session.close();
    }
  }
  report.elapsedMs = Date.now() - started;
  return report;
}

export function goVerifierCommands(directory: string): Builds<VerifierCommand> {
  const build = (tags: string[], output: string): VerifierCommand => {
    const result = spawnSync("go", ["build", ...tags, "-o", output, "./cmd/format-verify"], {
      cwd: GO_MODULE,
      encoding: "utf8",
    });
    if (result.status !== 0) {
      throw new Error(`differential: go build failed: ${result.stderr ?? result.error}`);
    }
    return { command: output, args: [] };
  };
  return {
    standard: build([], join(directory, "format-verify")),
    devRoot: build(["-tags", "marquekeydev"], join(directory, "format-verify-dev")),
  };
}

export function tsVerifierCommands(): Builds<VerifierCommand> {
  return {
    standard: scriptCommand(TS_ADAPTER),
    devRoot: scriptCommand(TS_ADAPTER, ["--conditions=marquekey-dev-root"]),
  };
}

export function nobleVerifierCommands(): Builds<VerifierCommand> {
  return {
    standard: scriptCommand(NOBLE_ADAPTER, ["--conditions=browser"]),
    devRoot: scriptCommand(NOBLE_ADAPTER, ["--conditions=browser", "--conditions=marquekey-dev-root"]),
  };
}

export function formatDifference(difference: Difference): string {
  return [
    `difference at seed ${JSON.stringify(difference.seed)} iteration ${difference.iteration}${difference.alone ? "" : " (only inside a batch: it does not repeat alone)"}`,
    `  vector: ${difference.vector}`,
    `  mutations: ${difference.steps.join(" + ")}`,
    `  repro: bun run differential:format --seed ${JSON.stringify(difference.seed)} --start ${difference.iteration} --count 1`,
    `  input: ${difference.line}`,
    `  ts: ${difference.ts}`,
    `  go: ${difference.go}`,
  ].join("\n");
}

export function formatSummary(report: DifferentialReport): string {
  const sorted = (map: Record<string, number>) =>
    Object.entries(map)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, value]) => `    ${key} ${value}`)
      .join("\n");
  return [
    `differential: ${report.count} inputs in ${(report.elapsedMs / 1000).toFixed(1)} s, ${report.differing} differences`,
    `  outcomes (${Object.keys(report.outcomes).length}):`,
    sorted(report.outcomes),
    "  warnings:",
    sorted(report.warnings),
    "  mutations:",
    sorted(report.mutations),
  ].join("\n");
}

function argument(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

async function main(argv: string[]): Promise<void> {
  const total = Number(argument(argv, "--count") ?? DEFAULT_COUNT);
  const start = Number(argument(argv, "--start") ?? 0);
  if (!Number.isInteger(total) || total <= 0 || !Number.isInteger(start) || start < 0) {
    process.stderr.write("usage: differential [--count N] [--seed S] [--start I] [--keep-going] [--noble]\n");
    process.exit(2);
  }
  const directory = mkdtempSync(join(tmpdir(), "marquekey-differential-"));
  try {
    const go = argv.includes("--noble") ? nobleVerifierCommands() : goVerifierCommands(directory);
    const ts = tsVerifierCommands();
    const report = await runDifferential({
      count: total,
      seed: argument(argv, "--seed") ?? "marquekey",
      start,
      standard: { ts: ts.standard, go: go.standard },
      devRoot: { ts: ts.devRoot, go: go.devRoot },
      keepGoing: argv.includes("--keep-going"),
      log: (line) => process.stdout.write(`${line}\n`),
    });
    for (const difference of report.differences) {
      process.stdout.write(`${formatDifference(difference)}\n`);
    }
    process.stdout.write(`${formatSummary(report)}\n`);
    process.exitCode = report.differing === 0 ? 0 : 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
