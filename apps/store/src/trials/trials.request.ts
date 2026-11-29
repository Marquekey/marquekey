const KEY = "store.trialRequest";
const keyOf = (slug: string) => `${KEY}.${slug}`;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function requestOfHash(hash: string): string | null {
  const request = new URLSearchParams(hash.replace(/^#/, "")).get("request");
  return request && JWS.test(request) ? request : null;
}

export function takeTrialRequest(slug: string): string | null {
  const fromHash = requestOfHash(window.location.hash);
  try {
    if (fromHash) {
      sessionStorage.setItem(keyOf(slug), fromHash);
      return fromHash;
    }
    const kept = sessionStorage.getItem(keyOf(slug));
    return kept && JWS.test(kept) ? kept : null;
  } catch {
    return fromHash;
  }
}

export function forgetTrialRequest(slug: string) {
  try {
    sessionStorage.removeItem(keyOf(slug));
  } catch {}
}

export function returnLink(url: string | null | undefined): { href: string; host: string } | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    const isAllowed = parsed.protocol === "https:" || (parsed.protocol === "http:" && LOOPBACK.has(parsed.hostname));
    return isAllowed ? { href: parsed.href, host: parsed.host } : null;
  } catch {
    return null;
  }
}

export function returnUrlOf(request: string | null): string | null {
  const payload = request?.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    const returnUrl = (claims as { returnUrl?: unknown } | null)?.returnUrl;
    return typeof returnUrl === "string" ? returnUrl : null;
  } catch {
    return null;
  }
}
