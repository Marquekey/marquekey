import {
  type CreatedQrRequest,
  type CreatedRequest,
  createActivationQr,
  createActivationRequest,
  createDeactivationRequest,
  createRefreshQr,
  createRefreshRequest,
  type RequestKey,
} from "@marquekey/format/sign";
import { RECENT_REQS_MAX } from "@marquekey/format/verify";
import type { Accepted, Verified } from "./document.ts";
import { invalidConfig } from "./errors.ts";
import { type SignedTarget, withPending } from "./pending.ts";
import type { SavedState } from "./state.ts";
import type { OfflineRequestKind } from "./types.ts";

export interface OfflineInput {
  kind: OfflineRequestKind;
  isQr: boolean;
  takeover: boolean;
  key: RequestKey;
  product: string;
  mode: "test" | "live";
  now: number;
  usage: Record<string, number>;
  version?: string;
  lkh?: string;
  epoch: number;
  target?: SignedTarget;
}

function textOf(created: CreatedRequest | CreatedQrRequest): string {
  return "qr" in created && typeof created.qr === "string" ? created.qr : created.token;
}

function targetOf(input: OfflineInput): SignedTarget {
  if (input.target === undefined) {
    throw invalidConfig("kind");
  }
  return input.target;
}

export async function createOfflineRequest(input: OfflineInput): Promise<{ created: CreatedRequest; text: string }> {
  const { kind, isQr, takeover, key, product, now, epoch } = input;
  if (isQr && kind === "deactivation") {
    throw invalidConfig("qr");
  }
  const base = { key, product, now };
  const report = {
    ...(input.version === undefined ? {} : { version: input.version }),
    ...(Object.keys(input.usage).length > 0 ? { usage: { ...input.usage } } : {}),
  };
  if (kind === "activation") {
    if (input.lkh === undefined) {
      throw invalidConfig("kind");
    }
    const request = { ...base, mode: input.mode, credential: { licenseKeyHash: input.lkh }, epoch, takeover };
    const created = isQr ? await createActivationQr(request) : await createActivationRequest({ ...request, ...report });
    return { created, text: textOf(created) };
  }
  const target = targetOf(input);
  if (kind === "refresh") {
    const request = { ...base, sub: target.sub, epoch, takeover };
    const created = isQr ? await createRefreshQr(request) : await createRefreshRequest({ ...request, ...report });
    return { created, text: textOf(created) };
  }
  const created = await createDeactivationRequest({ ...base, sub: target.sub, epoch: target.epoch });
  return { created, text: created.token };
}

export function withRequest(saved: SavedState, fingerprint: string, lkh?: string): SavedState {
  const earlier = (saved.memory.recentReqs ?? []).filter((req) => req !== fingerprint);
  const recentReqs = [...earlier, fingerprint].slice(-RECENT_REQS_MAX);
  const keys = { ...saved.requestKeys, ...(lkh === undefined ? {} : { [fingerprint]: lkh }) };
  const requestKeys = Object.fromEntries(Object.entries(keys).filter(([req]) => recentReqs.includes(req)));
  return { ...saved, memory: { ...saved.memory, recentReqs }, requestKeys };
}

export function withInstalledFile(
  saved: SavedState,
  input: { verified: Verified; text: string; previous: Accepted | null },
): SavedState {
  const { verified, text, previous } = input;
  const { req, sub } = verified.claims;
  const requested = req === undefined ? undefined : saved.requestKeys?.[req];
  const isSameLicense = previous === null || previous.claims.sub === sub;
  const answered =
    req === undefined ? {} : { serverStatus: "active" as const, serverReason: undefined, serverEpoch: undefined };
  const next: SavedState = {
    ...saved,
    ...verified.stored,
    ...answered,
    bundle: text,
    lkh: requested ?? (isSameLicense ? saved.lkh : undefined),
    activationId: isSameLicense ? saved.activationId : undefined,
    paused: req === undefined ? saved.paused : undefined,
  };
  return withPending(next, previous, { sub, epoch: saved.epoch });
}
