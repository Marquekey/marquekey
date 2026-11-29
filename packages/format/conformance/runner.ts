import { type ChildProcessByStdio, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { diffOutcome, type FieldDiff, jsonLine, type Outcome } from "./compare.ts";
import type { ConformanceVector } from "./types.ts";

type Child = ChildProcessByStdio<Writable, Readable, null>;

export const DEFAULT_TIMEOUT_MS = 2000;

export interface VerifierCommand {
  command: string;
  args: string[];
}

export interface RunOptions {
  vectors: readonly ConformanceVector[];
  verifier: VerifierCommand;
  devRootVerifier?: VerifierCommand;
  timeoutMs?: number;
}

export type VectorStatus = "passed" | "failed" | "timeout" | "skipped";

export interface VectorResult {
  id: string;
  status: VectorStatus;
  diffs: FieldDiff[];
  detail?: string;
}

export interface Report {
  total: number;
  passed: number;
  failed: number;
  timedOut: number;
  skipped: number;
  results: VectorResult[];
}

type Reply = { line: string } | { timeout: true } | { exited: true };

export interface Batch {
  replies: string[];
  ended?: "timeout" | "exited";
}

const SCRIPT_FLAGS = process.versions.bun
  ? []
  : ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];

export function scriptCommand(file: string, extra: string[] = []): VerifierCommand {
  return { command: process.execPath, args: [...SCRIPT_FLAGS, ...extra, file] };
}

export class Session {
  private child: Child | undefined;
  private lines: string[] = [];
  private waiter: (() => void) | undefined;
  private closed = false;

  private readonly verifier: VerifierCommand;

  constructor(verifier: VerifierCommand) {
    this.verifier = verifier;
  }

  private start(): Child {
    const child = spawn(this.verifier.command, this.verifier.args, {
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    this.lines = [];
    this.closed = false;
    const wake = () => this.waiter?.();
    const current = () => this.child === child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (current()) {
        this.lines.push(line);
        wake();
      }
    });
    const end = () => {
      if (current()) {
        this.closed = true;
        wake();
      }
    };
    child.on("close", end);
    child.on("error", end);
    child.stdin.on("error", () => undefined);
    return child;
  }

  async exchangeMany(lines: readonly string[], timeoutMs: number): Promise<Batch> {
    const child = this.child && !this.closed ? this.child : this.start();
    child.stdin.write(lines.map((line) => `${line}\n`).join(""));
    const deadline = Date.now() + timeoutMs;
    const replies: string[] = [];
    while (replies.length < lines.length) {
      const next = this.lines.shift();
      if (next !== undefined) {
        replies.push(next);
        continue;
      }
      if (this.closed) {
        return { replies, ended: "exited" };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this.kill();
        return { replies, ended: "timeout" };
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiter = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.waiter = undefined;
    }
    return { replies };
  }

  async exchange(line: string, timeoutMs: number): Promise<Reply> {
    const { replies, ended } = await this.exchangeMany([line], timeoutMs);
    const [reply] = replies;
    if (reply !== undefined) {
      return { line: reply };
    }
    return ended === "timeout" ? { timeout: true } : { exited: true };
  }

  restart(): void {
    this.kill();
  }

  private kill(): void {
    this.child?.kill("SIGKILL");
    this.child = undefined;
  }

  close(): void {
    this.child?.stdin.end();
    this.kill();
  }
}

function judge(vector: ConformanceVector, reply: Reply, timeoutMs: number): VectorResult {
  if ("timeout" in reply) {
    return { id: vector.id, status: "timeout", diffs: [], detail: `no reply within ${timeoutMs} ms` };
  }
  if ("exited" in reply) {
    return { id: vector.id, status: "failed", diffs: [], detail: "verifier exited before replying" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.line);
  } catch {
    return { id: vector.id, status: "failed", diffs: [], detail: "reply is not valid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { id: vector.id, status: "failed", diffs: [], detail: "reply is not a JSON object" };
  }
  const outcome = parsed as Outcome;
  if (outcome.id !== vector.id) {
    return { id: vector.id, status: "failed", diffs: [], detail: `reply id is ${JSON.stringify(outcome.id)}` };
  }
  const diffs = diffOutcome(vector.expected as Outcome, outcome);
  return { id: vector.id, status: diffs.length === 0 ? "passed" : "failed", diffs };
}

export async function runConformance(options: RunOptions): Promise<Report> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const standard = new Session(options.verifier);
  const devRoot = options.devRootVerifier === undefined ? undefined : new Session(options.devRootVerifier);
  const results: VectorResult[] = [];
  try {
    for (const vector of options.vectors) {
      const session = vector.build === "dev-root" ? devRoot : standard;
      if (session === undefined) {
        results.push({ id: vector.id, status: "skipped", diffs: [], detail: "no --dev-root-command" });
        continue;
      }
      const line = jsonLine({ id: vector.id, kind: vector.kind, input: vector.input });
      const result = judge(vector, await session.exchange(line, timeoutMs), timeoutMs);
      if (result.status === "failed" && result.diffs.length === 0) {
        session.restart();
      }
      results.push(result);
    }
  } finally {
    standard.close();
    devRoot?.close();
  }
  const count = (status: VectorStatus) => results.filter((result) => result.status === status).length;
  return {
    total: results.length,
    passed: count("passed"),
    failed: count("failed"),
    timedOut: count("timeout"),
    skipped: count("skipped"),
    results,
  };
}

export async function loadVectors(directory: string): Promise<ConformanceVector[]> {
  const index = JSON.parse(await readFile(join(directory, "index.json"), "utf8")) as { vectors: { file: string }[] };
  return Promise.all(
    index.vectors.map(
      async ({ file }) => JSON.parse(await readFile(join(directory, file), "utf8")) as ConformanceVector,
    ),
  );
}

export function formatReport(report: Report): string {
  const labels = { failed: "FAIL", timeout: "TIMEOUT", skipped: "SKIP" } as const;
  const lines: string[] = [];
  for (const result of report.results) {
    if (result.status === "passed") {
      continue;
    }
    lines.push(`${labels[result.status]} ${result.id}`);
    for (const diff of result.diffs) {
      lines.push(`  ${diff.field}: expected ${JSON.stringify(diff.expected)}, got ${JSON.stringify(diff.actual)}`);
    }
  }
  lines.push(
    `passed ${report.passed}/${report.total}, failed ${report.failed}, timed out ${report.timedOut}, skipped ${report.skipped}`,
  );
  return lines.join("\n");
}
