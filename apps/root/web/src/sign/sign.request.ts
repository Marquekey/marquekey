import type { RequestWant } from "./sign.ceiling.tsx";

const RESELLER_ISSUER_PREFIX = "rsli_";
const RESELLER_ONLY = "report.sign";
const RESELLER_CAPS = ["license.issue", RESELLER_ONLY];

export interface RequestClaims {
  aud?: string;
  mod?: string;
  sub?: string;
  name?: string;
  want?: RequestWant & { cap?: string[] };
}

export const isResellerRequest = (claims: RequestClaims | null) =>
  claims !== null &&
  (claims.sub?.startsWith(RESELLER_ISSUER_PREFIX) === true || claims.want?.cap?.includes(RESELLER_ONLY) === true);

export const canBeForClient = (claims: RequestClaims | null) =>
  claims === null || RESELLER_CAPS.every((cap) => claims.want?.cap?.includes(cap) === true);

export function requestClaims(request: string): RequestClaims | null {
  const payload = request.trim().split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    return JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as RequestClaims;
  } catch {
    return null;
  }
}
