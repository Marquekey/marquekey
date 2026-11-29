import { outcomeWith } from "../conformance/outcome.ts";
import type { BundleInput } from "../conformance/types.ts";
import { parseBundle } from "../src/bundle.ts";
import { decodeBase64url } from "../src/encoding.ts";
import * as devRootBuild from "../src/verify.dev-root.ts";
import * as defaultBuild from "../src/verify.ts";
import type { Vector } from "./vectors.model.ts";

type Expected = Record<string, unknown>;

function leafClaims(input: BundleInput): Record<string, unknown> {
  const payload = parseBundle(input.bundle, input.leafTyp).leaf.split(".")[1] ?? "";
  return JSON.parse(new TextDecoder().decode(decodeBase64url(payload))) as Record<string, unknown>;
}

async function completeBundle(vector: Extract<Vector, { kind: "bundle" }>, expected: Expected): Promise<Expected> {
  const claims = leafClaims(vector.input);
  const isLicense = vector.input.leafTyp === "license+jwt";
  const build = vector.build === "dev-root" ? devRootBuild : defaultBuild;
  const stored = expected.state ?? ((await outcomeWith(build, vector)) as Expected).state;
  return {
    result: expected.result,
    ...("reason" in expected ? { reason: expected.reason } : {}),
    features: isLicense ? expected.features : null,
    limits: isLicense ? expected.limits : null,
    plan: isLicense ? claims.plan : null,
    sub: claims.sub,
    exp: claims.exp,
    graceUntil: expected.graceUntil,
    warnings: expected.warnings,
    state: stored,
  };
}

export async function completeExpected(vector: Vector): Promise<Vector> {
  const expected = vector.expected as unknown as Expected;
  if (expected.result === "error") {
    const { result, code, cause } = expected;
    return { ...vector, expected: { result, code, ...(cause === undefined ? {} : { cause }) } } as Vector;
  }
  if (vector.kind === "bundle") {
    return { ...vector, expected: await completeBundle(vector, expected) } as unknown as Vector;
  }
  return vector;
}
