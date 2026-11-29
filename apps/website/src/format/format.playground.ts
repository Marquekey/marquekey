import { FormatError, verifyBundle } from "@marquekey/format/verify";
import type { PlaygroundVector } from "./format.vectors.ts";

export type PlaygroundOutcome = {
  result: string;
  reason: string | null;
  code: string | null;
  features: string[];
  limits: Record<string, number>;
  plan: string | null;
  exp: number | null;
  graceUntil: number | null;
};

export type DecodedBundle = { certificate: unknown; license: unknown } | null;

function base64UrlToText(value: string): string {
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

function payloadOf(token: string | undefined): unknown {
  const payload = token?.split(".")[1];
  if (payload === undefined) {
    return null;
  }
  return JSON.parse(base64UrlToText(payload));
}

export function decodeBundle(bundle: string): DecodedBundle {
  try {
    const parts = bundle.split("~");
    return { certificate: payloadOf(parts[1]), license: payloadOf(parts[2]) };
  } catch {
    return null;
  }
}

export async function runPlaygroundVector(vector: PlaygroundVector): Promise<PlaygroundOutcome> {
  const { bundle, state, ...rest } = vector.input;
  const { revocations, ...memory } = state;
  try {
    const verification = await verifyBundle(bundle, { ...rest, revocations, memory });
    const status = verification.state as { result: string; reason?: string };
    return {
      result: status.result,
      reason: status.reason ?? null,
      code: null,
      features: [...verification.features].sort(),
      limits: verification.limits,
      plan: verification.license.plan,
      exp: verification.license.exp,
      graceUntil: verification.graceUntil,
    };
  } catch (error) {
    if (error instanceof FormatError) {
      return {
        result: "error",
        reason: null,
        code: error.code,
        features: [],
        limits: {},
        plan: null,
        exp: null,
        graceUntil: null,
      };
    }
    throw error;
  }
}
