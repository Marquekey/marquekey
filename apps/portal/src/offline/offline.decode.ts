import {
  ACTIVATION_REQUEST_TYP,
  DEACTIVATION_REQUEST_TYP,
  FORMAT_LIMITS,
  REFRESH_REQUEST_TYP,
} from "@marquekey/format/schemas";

export type RequestKind = "activation" | "refresh" | "deactivation";

export const REQUEST_FILE_MAX_BYTES = FORMAT_LIMITS.jwsBytes;

export interface OfflineRequest {
  token: string;
  kind: RequestKind;
}

const KINDS: Readonly<Record<string, RequestKind>> = {
  [ACTIVATION_REQUEST_TYP]: "activation",
  [REFRESH_REQUEST_TYP]: "refresh",
  [DEACTIVATION_REQUEST_TYP]: "deactivation",
};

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

export async function requestFromText(text: string): Promise<OfflineRequest | null> {
  const token = text.trim();
  const kind = JWS.test(token) ? kindOf(token) : null;
  return kind === null ? null : { token, kind };
}
