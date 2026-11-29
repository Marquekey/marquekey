import type {
  BundleInput,
  CanonInput,
  CompositeInput,
  RequestInput,
  RequestTyp,
  RevocationInput,
  StoredList,
  VectorState,
} from "../conformance/types.ts";

export type {
  BundleInput,
  CanonInput,
  CompositeInput,
  RequestInput,
  RequestTyp,
  RevocationInput,
  StoredList,
  VectorState,
};

export const PRODUCT = "prod_vectors";
export const OTHER_PRODUCT = "prod_vectors_other";
export const LICENSE_SUB = "lic_01JB7R1N8C";
export const LICENSE_TYP = "license+jwt";
export const MANIFEST_TYP = "artifact-manifest+jwt";

export const EMPTY_STATE: VectorState = {
  maxIat: 0,
  revocations: {},
  maxIatBySub: {},
  maxPubByChannelName: {},
  recentReqs: [],
};

export interface ErrorExpected {
  result: "error";
  code: string;
  cause?: string;
}

export interface BundleExpected {
  result: "valid" | "grace" | "expired";
  reason?: string;
  features?: string[] | null;
  limits?: Record<string, number> | null;
  plan?: string | null;
  sub?: string;
  exp?: number;
  graceUntil: number;
  warnings: string[];
  state?: VectorState;
}

export interface OkExpected {
  result: "ok";
  token?: string;
  revoked?: string[];
  warnings?: string[];
  state?: { revocations: Record<string, StoredList> };
}

interface VectorBase {
  id: string;
  description: string;
  fabricated?: true;
  recipe?: string;
  build?: "dev-root";
}

export type Vector = VectorBase &
  (
    | { kind: "bundle"; input: BundleInput; expected: BundleExpected | ErrorExpected }
    | { kind: "request"; input: RequestInput; expected: OkExpected | ErrorExpected }
    | { kind: "canon"; input: CanonInput; expected: OkExpected | ErrorExpected }
    | { kind: "revocation"; input: RevocationInput; expected: OkExpected | ErrorExpected }
    | { kind: "composite"; input: CompositeInput; expected: { result: "valid" } | ErrorExpected }
  );

export function replaceOnce(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  if (at === -1 || text.indexOf(from, at + 1) !== -1) {
    throw new Error(`vectors: expected exactly one ${from}`);
  }
  return `${text.slice(0, at)}${to}${text.slice(at + from.length)}`;
}
