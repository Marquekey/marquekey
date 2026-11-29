import {
  ACTIVATION_REQUEST_TYP,
  DEACTIVATION_REQUEST_TYP,
  FORMAT_LIMITS,
  QR_PREFIX,
  REFRESH_REQUEST_TYP,
} from "@marquekey/format/schemas";
import { decodeRequestQr } from "@marquekey/format/verify";
import jsqr from "jsqr";

export type RequestKind = "activation" | "refresh" | "deactivation";

export const REQUEST_FILE_MAX_BYTES = FORMAT_LIMITS.jwsBytes;

export interface OfflineRequest {
  token: string;
  kind: RequestKind;
}

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const KINDS: Readonly<Record<string, RequestKind>> = {
  [ACTIVATION_REQUEST_TYP]: "activation",
  [REFRESH_REQUEST_TYP]: "refresh",
  [DEACTIVATION_REQUEST_TYP]: "deactivation",
};

type QrReader = typeof import("jsqr").default;

const readQr = ((jsqr as { default?: QrReader }).default ?? jsqr) as QrReader;

const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function base64UrlText(part: string): string {
  const base64 = part.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

function kindOf(token: string): RequestKind | null {
  try {
    const header = JSON.parse(base64UrlText(token.split(".")[0] ?? "")) as { typ?: unknown };
    return typeof header.typ === "string" ? (KINDS[header.typ] ?? null) : null;
  } catch {
    return null;
  }
}

function qrCandidates(text: string): string[] {
  const start = text.indexOf(QR_PREFIX);
  const qr = text.slice(start);
  let decoded = qr;
  try {
    decoded = decodeURIComponent(qr);
  } catch {
    decoded = qr;
  }
  return [...new Set([qr, qr.replaceAll("%20", " "), decoded])];
}

async function tokenOf(text: string): Promise<string | null> {
  if (!text.includes(QR_PREFIX)) {
    return JWS.test(text) ? text : null;
  }
  for (const candidate of qrCandidates(text)) {
    const token = await decodeRequestQr(candidate).catch(() => null);
    if (token !== null) {
      return token;
    }
  }
  return null;
}

export async function requestFromText(text: string): Promise<OfflineRequest | null> {
  const token = await tokenOf(text.trim());
  const kind = token === null ? null : kindOf(token);
  return token !== null && kind !== null ? { token, kind } : null;
}

export function qrTextOf(
  pixels: Pixels,
  inversionAttempts: "attemptBoth" | "dontInvert" = "attemptBoth",
): string | null {
  return readQr(pixels.data, pixels.width, pixels.height, { inversionAttempts })?.data ?? null;
}

export async function requestFromPixels(pixels: Pixels): Promise<OfflineRequest | null> {
  const text = qrTextOf(pixels);
  return text === null ? null : requestFromText(text);
}

export function preloadedRequest(hash: string): string | null {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  return fragment.startsWith(QR_PREFIX) ? fragment : null;
}
