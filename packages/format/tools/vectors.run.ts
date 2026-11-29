import { matchesExpected, type Outcome } from "../conformance/compare.ts";
import { outcomeWith } from "../conformance/outcome.ts";
import * as devRootBuild from "../src/verify.dev-root.ts";
import * as defaultBuild from "../src/verify.ts";
import type { Vector } from "./vectors.model.ts";

export interface VectorReport {
  id: string;
  passed: boolean;
  expected: Outcome;
  outcome: Outcome;
}

export async function runVectors(vectors: readonly Vector[]): Promise<VectorReport[]> {
  const reports: VectorReport[] = [];
  for (const vector of vectors) {
    const expected: Outcome = { ...vector.expected };
    const outcome = await outcomeWith(vector.build === "dev-root" ? devRootBuild : defaultBuild, vector);
    reports.push({ id: vector.id, passed: matchesExpected(expected, outcome), expected, outcome });
  }
  return reports;
}
