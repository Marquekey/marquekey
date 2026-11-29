export type DocumentMode = "test" | "live";

export interface StoredList {
  seq: number;
  token: string;
}

export interface VectorState {
  maxIat: number;
  maxSeenNow?: number;
  revocations: Record<string, StoredList>;
  maxIatBySub: Record<string, number>;
  maxPubByChannelName: Record<string, number>;
  recentReqs: string[];
}

export interface BundleInput {
  bundle: string;
  product: string;
  roots: string[];
  instance?: string;
  now: number;
  state: VectorState;
  leafTyp: "license+jwt" | "artifact-manifest+jwt";
  revokedIssuers: string[];
  devRoot?: string;
  installed?: boolean;
  fromFile?: boolean;
}

export type RequestTyp =
  | "activation-request+jwt"
  | "refresh-request+jwt"
  | "deactivation-request+jwt"
  | "trial-request+jwt"
  | "trial-claim+jwt"
  | "issuer-request+jwt";

export interface RequestInput {
  token: string;
  typ: RequestTyp;
  channel: "network" | "file";
  product: string;
  mod: DocumentMode;
  now: number;
  seenHashes?: string[];
  activation?: { epoch: number; lastIat: number };
}

export interface CanonInput {
  method: string;
  target: string;
  license: string;
  jkt: string;
  epoch: number;
  timestamp: number;
  nonce: string;
  body: string;
  signature: string;
  jwk: { kty: "AKP"; alg: "mldsa65-ed25519"; pub: string };
}

export interface RevocationInput {
  token: string;
  roots: string[];
  product: string;
  mod: DocumentMode;
  state?: { revocations: Record<string, StoredList> };
}

export interface CompositeInput {
  alg: string;
  jwk: unknown;
  domain: string;
  message: string;
  signature: string;
}

export type VectorKind = "bundle" | "request" | "canon" | "revocation" | "composite";

export interface ConformanceVector {
  id: string;
  kind: VectorKind;
  build?: "dev-root";
  input: unknown;
  expected: object;
}
