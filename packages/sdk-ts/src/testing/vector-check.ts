import { type ExpiredReason, VERIFIER_TO_SDK, type VerifierError } from "@marquekey/format/verifier-errors";
import type { DocumentMemory, StoredRevocations } from "@marquekey/format/verify";
import { loadContracts } from "../contracts.ts";
import { stateAt, verifyDocument } from "../document.ts";
import { MarquekeyError } from "../errors.ts";

export interface LicenseVector {
  id: string;
  build?: string;
  input: {
    bundle: string;
    product: string;
    roots: string[];
    instance?: string;
    now: number;
    leafTyp: string;
    revokedIssuers?: string[];
    installed?: boolean;
    fromFile?: boolean;
    state?: DocumentMemory & { revocations?: StoredRevocations };
  };
  expected: {
    result: "valid" | "grace" | "expired" | "error";
    code?: VerifierError;
    cause?: string;
    reason?: ExpiredReason;
  };
}

export interface VectorReport {
  checked: number;
  failed: string[];
}

export function isLicenseVector(vector: LicenseVector): boolean {
  return vector.input.leafTyp === "license+jwt" && vector.build === undefined && vector.input.instance !== undefined;
}

function expectedOutcome(expected: LicenseVector["expected"]): string {
  if (expected.result !== "error") {
    return `${expected.result}:${expected.reason === undefined ? "" : VERIFIER_TO_SDK[expected.reason]}`;
  }
  const code = VERIFIER_TO_SDK[expected.code as VerifierError];
  const cause = expected.cause ?? (code === "invalid_document" ? expected.code : undefined);
  return `error:${code}:${cause ?? ""}`;
}

async function actualOutcome(vector: LicenseVector): Promise<string> {
  const { input } = vector;
  const { revocations = {}, ...memory } = input.state ?? { maxIat: 0, maxIatBySub: {} };
  try {
    const verified = await verifyDocument(
      input.bundle,
      {
        product: input.product,
        roots: input.roots,
        mode: "live",
        revokedIssuers: input.revokedIssuers ?? [],
        instance: input.instance as string,
      },
      { memory, revocations, now: input.now, installed: input.installed ?? false, fromFile: input.fromFile ?? false },
    );
    const { state, reason } = stateAt(verified, input.now);
    return `${state}:${reason ?? ""}`;
  } catch (error) {
    if (!(error instanceof MarquekeyError)) {
      return `thrown:${String(error)}`;
    }
    return `error:${error.code}:${typeof error.cause === "string" ? error.cause : ""}`;
  }
}

export async function checkLicenseVectors(vectors: readonly LicenseVector[]): Promise<VectorReport> {
  await loadContracts();
  const failed: string[] = [];
  const cases = vectors.filter(isLicenseVector);
  for (const vector of cases) {
    if ((await actualOutcome(vector)) !== expectedOutcome(vector.expected)) {
      failed.push(vector.id);
    }
  }
  return { checked: cases.length, failed };
}
