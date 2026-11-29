import type { VerifierWarning } from "@marquekey/format/verifier-errors";
import type { StoredRevocations } from "@marquekey/format/verify";
import { verifyRevocationList } from "@marquekey/format/verify";
import type { VerifierSetup } from "./document.ts";
import { toDocumentError } from "./errors.ts";
import { type Destination, rejection, send } from "./http.ts";

export interface MergedRevocations {
  revocations: StoredRevocations;
  revoked: string[];
  warnings: VerifierWarning[];
}

export async function mergeRevocations(
  tokens: readonly string[],
  setup: VerifierSetup,
  revocations: StoredRevocations,
): Promise<MergedRevocations> {
  let merged = revocations;
  const revoked = new Set<string>();
  const warnings = new Set<VerifierWarning>();
  for (const token of tokens) {
    const result = await verifyRevocationList(token, {
      product: setup.product,
      roots: setup.roots,
      mod: setup.mode,
      revocations: merged,
    }).catch((error: unknown) => {
      throw toDocumentError(error);
    });
    merged = result.revocations;
    for (const kid of result.revoked) {
      revoked.add(kid);
    }
    for (const warning of result.warnings) {
      warnings.add(warning);
    }
  }
  return { revocations: merged, revoked: [...revoked], warnings: [...warnings] };
}

export function newestPerRoot(current: StoredRevocations, fetched: StoredRevocations): StoredRevocations {
  const newest: Record<string, StoredRevocations[string]> = { ...current };
  for (const [rootKid, list] of Object.entries(fetched)) {
    const stored = newest[rootKid];
    if (stored === undefined || list.seq > stored.seq) {
      newest[rootKid] = list;
    }
  }
  return newest;
}

export async function fetchRevocations(
  setup: VerifierSetup,
  destination: Destination,
  current: StoredRevocations,
): Promise<MergedRevocations | null> {
  const query = `aud=${encodeURIComponent(setup.product)}&mod=${setup.mode}`;
  const reply = await send(`${destination.src}/v1/instance/revocations?${query}`, { method: "GET" }, destination);
  if (reply.status === 204) {
    return null;
  }
  if (reply.status !== 200) {
    throw rejection(reply);
  }
  const tokens = reply.text.split("\n").filter((token) => token.trim() !== "");
  return mergeRevocations(tokens, setup, current);
}
