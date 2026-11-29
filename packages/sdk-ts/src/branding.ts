import { contracts } from "./contracts.ts";
import { type Destination, rejection, send } from "./http.ts";
import type { Branding } from "./types.ts";

interface BrandingQuery {
  product: string;
  mode: string;
  locale?: string;
}

export function parseBranding(text: string): Branding | null {
  try {
    const parsed = contracts().brandingV1Schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function fetchBranding(query: BrandingQuery, destination: Destination): Promise<string> {
  const params = new URLSearchParams({ mode: query.mode });
  if (query.locale !== undefined) {
    params.set("locale", query.locale);
  }
  const url = `${destination.src}/v1/public/products/${encodeURIComponent(query.product)}/branding?${params}`;
  const reply = await send(url, { method: "GET" }, destination);
  if (reply.status !== 200) {
    throw rejection(reply);
  }
  const branding = parseBranding(reply.text);
  if (branding === null) {
    throw rejection(reply);
  }
  return JSON.stringify(branding);
}
