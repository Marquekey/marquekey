import { CLOCK_TOLERANCE_SECONDS } from "./claims.ts";
import { FormatError, type VerifierState } from "./verifier-errors.ts";

export const CLOCK_ROLLBACK_SECONDS = 86_400;
export const RECENT_REQS_MAX = 8;

interface DatedDocument {
  sub: string;
  iat: number;
  exp: number;
  grace: number;
}

interface IssuerValidity {
  sub: string;
  exp: number;
  grace: number;
}

export interface DocumentMemory {
  maxIat: number;
  maxSeenNow?: number;
  maxIatBySub: Readonly<Record<string, number>>;
  maxPubByChannelName?: Readonly<Record<string, number>>;
  recentReqs?: readonly string[];
}

export interface DocumentStatus {
  state: VerifierState;
  graceUntil: number;
}

export const EMPTY_DOCUMENT_MEMORY: DocumentMemory = { maxIat: 0, maxIatBySub: {} };

export function clockMarkOf(memory: DocumentMemory, iat: number): number {
  return Math.max(memory.maxIat, memory.maxSeenNow ?? 0, iat);
}

export function observeClock<Memory extends DocumentMemory>(memory: Memory, now: number, graceUntil: number): Memory {
  return { ...memory, maxSeenNow: Math.max(memory.maxSeenNow ?? 0, Math.min(now, graceUntil)) };
}

export function isBoundTo(memory: DocumentMemory, req: string | undefined): req is string {
  return req !== undefined && (memory.recentReqs ?? []).includes(req);
}

export function bindToRequest<Memory extends DocumentMemory>(
  memory: Memory,
  document: { iat: number; req: string },
): Memory {
  const recentReqs = (memory.recentReqs ?? []).filter((fingerprint) => fingerprint !== document.req);
  return { ...memory, maxSeenNow: document.iat, recentReqs };
}

export function evaluateDocumentState(input: {
  document: DatedDocument;
  issuer: IssuerValidity;
  revokedIssuers: ReadonlySet<string>;
  memory: DocumentMemory;
  now: number;
}): DocumentStatus {
  const { document, issuer, revokedIssuers, memory, now } = input;
  const issuerGraceUntil = issuer.exp + issuer.grace;
  const graceUntil = Math.min(document.exp + document.grace, issuerGraceUntil);
  if (revokedIssuers.has(issuer.sub)) {
    return { state: { result: "expired", reason: "issuer_revoked" }, graceUntil };
  }
  if (clockMarkOf(memory, document.iat) > now + CLOCK_ROLLBACK_SECONDS + CLOCK_TOLERANCE_SECONDS) {
    return { state: { result: "expired", reason: "clock_rollback" }, graceUntil };
  }
  if (now >= issuerGraceUntil) {
    return { state: { result: "expired", reason: "issuer_expired" }, graceUntil };
  }
  if (now < document.exp) {
    return { state: { result: "valid" }, graceUntil };
  }
  if (now < graceUntil) {
    return { state: { result: "grace" }, graceUntil };
  }
  return { state: { result: "expired", reason: "document_expired" }, graceUntil };
}

function storedIatOf(memory: DocumentMemory, sub: string): number | undefined {
  return Object.hasOwn(memory.maxIatBySub, sub) ? memory.maxIatBySub[sub] : undefined;
}

export function assertNotStale(document: Pick<DatedDocument, "sub" | "iat">, memory: DocumentMemory): void {
  const stored = storedIatOf(memory, document.sub);
  if (stored !== undefined && document.iat < stored) {
    throw new FormatError("stale_document");
  }
}

export function rememberDocument<Memory extends DocumentMemory>(
  memory: Memory,
  document: Pick<DatedDocument, "sub" | "iat">,
): Memory {
  const stored = storedIatOf(memory, document.sub) ?? 0;
  return {
    ...memory,
    maxIat: Math.max(memory.maxIat, document.iat),
    maxSeenNow: Math.max(memory.maxSeenNow ?? 0, document.iat),
    maxIatBySub: { ...memory.maxIatBySub, [document.sub]: Math.max(stored, document.iat) },
  };
}
