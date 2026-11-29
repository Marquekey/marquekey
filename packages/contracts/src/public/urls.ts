import type { LiveOrTest } from "../primitives.ts";

function modeRoot(base: string, mode: LiveOrTest): string {
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, "");
  return mode === "test" ? `${url.origin}/test${path}` : `${url.origin}${path}`;
}

export function storeUrls(base: string, slug: string, mode: LiveOrTest = "live") {
  const root = modeRoot(base, mode);
  const product = `${root}/${encodeURIComponent(slug)}`;
  return {
    plans: product,
    buy(params: { instance?: string; plan?: string; feature?: string } = {}): string {
      const query = new URLSearchParams(
        Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ).toString();
      return query === "" ? `${product}/buy` : `${product}/buy?${query}`;
    },
    trial: (request: string) => `${product}/trial#request=${request}`,
    paymentLink: (token: string) => `${root}/pay/${encodeURIComponent(token)}`,
  };
}

export function portalUrls(base: string, slug: string, mode: LiveOrTest = "live") {
  const root = modeRoot(base, mode);
  const product = `${root}/${encodeURIComponent(slug)}`;
  return {
    license: (licenseId: string) => `${product}/licenses/${encodeURIComponent(licenseId)}`,
    activationCode: (code: string) => `${root}/a/${encodeURIComponent(code)}`,
    offline: (qrRequest?: string) =>
      qrRequest === undefined ? `${product}/offline` : `${product}/offline#${qrRequest}`,
  };
}
