import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptCommand } from "../conformance/runner.ts";
import { loadCorpus } from "./differential.corpus.ts";
import {
  caseOf,
  formatDifference,
  goVerifierCommands,
  nobleVerifierCommands,
  runDifferential,
  tsVerifierCommands,
  VECTORS_DIR,
} from "./differential.ts";

const directory = mkdtempSync(join(tmpdir(), "marquekey-differential-test-"));
process.once("exit", () => {
  rmSync(directory, { recursive: true, force: true });
});
const go = goVerifierCommands(directory);
const ts = tsVerifierCommands();
const noble = nobleVerifierCommands();
const brokenAudience = scriptCommand(join(import.meta.dirname, "../conformance/fixtures/broken-audience.ts"));

describe("differential fuzzer", () => {
  test("the same seed and iteration give the same input", async () => {
    const corpus = await loadCorpus(VECTORS_DIR);
    const first = await Promise.all([0, 1, 2, 3].map((iteration) => caseOf(corpus, "fixed", iteration)));
    const again = await Promise.all([0, 1, 2, 3].map((iteration) => caseOf(corpus, "fixed", iteration)));
    const other = await Promise.all([0, 1, 2, 3].map((iteration) => caseOf(corpus, "other", iteration)));
    expect(again.map((item) => item.line)).toEqual(first.map((item) => item.line));
    expect(other.map((item) => item.line)).not.toEqual(first.map((item) => item.line));
  });

  test("the TS and Go verifiers give the same full output on mutated inputs", async () => {
    const report = await runDifferential({
      count: 5000,
      seed: "suite",
      standard: { ts: ts.standard, go: go.standard },
      devRoot: { ts: ts.devRoot, go: go.devRoot },
    });
    expect(report.differences.map(formatDifference)).toEqual([]);
    expect(report.count).toBe(5000);
    const outcomes = Object.keys(report.outcomes);
    for (const reached of [
      "valid",
      "grace",
      "ok",
      "expired:document_expired",
      "error:bad_signature",
      "error:too_large",
    ]) {
      expect([reached, outcomes.includes(reached)]).toEqual([reached, true]);
    }
    expect(outcomes.length).toBeGreaterThan(20);
  }, 120000);

  test("the browser variant with the noble ML-DSA-65 adapter gives the same full output as the default variant (PQ test 18)", async () => {
    const report = await runDifferential({
      count: 1500,
      seed: "noble",
      standard: { ts: ts.standard, go: noble.standard },
      devRoot: { ts: ts.devRoot, go: noble.devRoot },
    });
    expect(report.differences.map(formatDifference)).toEqual([]);
    expect(report.count).toBe(1500);
    for (const reached of ["valid", "ok", "error:bad_signature"]) {
      expect([reached, Object.keys(report.outcomes).includes(reached)]).toEqual([reached, true]);
    }
  }, 180000);

  test("the composite kind is among the fuzzed inputs, with its own mutations", async () => {
    const corpus = await loadCorpus(VECTORS_DIR);
    const cases = await Promise.all(
      Array.from({ length: 400 }, (_, iteration) => caseOf(corpus, "composite", iteration)),
    );
    const composite = cases.filter((item) => item.vector.kind === "composite");
    expect(composite.length).toBeGreaterThan(20);
    expect(new Set(composite.flatMap((item) => item.steps.map((step) => step.mutation))).size).toBeGreaterThan(5);
  });

  test("a verifier that ignores aud is caught with a minimal input", async () => {
    const report = await runDifferential({
      count: 2000,
      seed: "suite",
      standard: { ts: ts.standard, go: brokenAudience },
      devRoot: { ts: ts.devRoot, go: ts.devRoot },
    });
    const [difference] = report.differences;
    expect(report.differing).toBeGreaterThan(0);
    expect(difference?.ts.includes('"code":"wrong_audience"')).toBe(true);
    expect(difference?.go.includes("wrong_audience")).toBe(false);
    expect(formatDifference(difference as NonNullable<typeof difference>)).toContain(
      `--seed "suite" --start ${difference?.iteration} --count 1`,
    );
  }, 120000);
});
