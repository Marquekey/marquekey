const KEY = "store.trialRequest";
const keyOf = (slug: string) => `${KEY}.${slug}`;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REQUEST_ID = /^trq_[A-Za-z0-9_-]{22}$/;

export function idOfHash(hash: string): string | null {
  const id = new URLSearchParams(hash.replace(/^#/, "")).get("id");
  return id && REQUEST_ID.test(id) ? id : null;
}

export function takeTrialRequest(slug: string): string | null {
  const fromHash = idOfHash(window.location.hash);
  try {
    if (fromHash) {
      sessionStorage.setItem(keyOf(slug), fromHash);
      return fromHash;
    }
    const kept = sessionStorage.getItem(keyOf(slug));
    return kept && REQUEST_ID.test(kept) ? kept : null;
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
