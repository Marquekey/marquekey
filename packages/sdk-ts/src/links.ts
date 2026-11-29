import { contracts } from "./contracts.ts";
import { type Destination, rejection, send } from "./http.ts";

interface LinksQuery {
  product: string;
  mode: string;
}

export interface ProductLinks {
  buyUrl: string | null;
  salesContactUrl: string | null;
  upgradeUrls: Record<string, string>;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function parseLinks(text: string): ProductLinks | null {
  const parsed = contracts().publicLinksV1Schema.safeParse(parseJson(text));
  if (!parsed.success) {
    return null;
  }
  const { buyUrl, salesContactUrl, upgradeUrls } = parsed.data;
  return { buyUrl, salesContactUrl, upgradeUrls };
}

export async function fetchLinks(query: LinksQuery, destination: Destination): Promise<string> {
  const params = new URLSearchParams({ product: query.product, mode: query.mode });
  const reply = await send(`${destination.src}/v1/public/links?${params}`, { method: "GET" }, destination);
  if (reply.status !== 200) {
    throw rejection(reply);
  }
  const parsed = contracts().publicLinksV1Schema.safeParse(parseJson(reply.text));
  if (!parsed.success) {
    throw rejection(reply);
  }
  return JSON.stringify(parsed.data);
}

export interface UpgradeSources {
  links: ProductLinks | null;
  salesContactUrl: string | null;
  configured: string | undefined;
}

export function upgradeLinkFor(sources: UpgradeSources, feature: string | undefined): string | null {
  const { links, configured } = sources;
  const sales = links?.salesContactUrl ?? sources.salesContactUrl;
  if (feature === undefined) {
    return links?.buyUrl ?? sales ?? configured ?? null;
  }
  const own = links !== null && Object.hasOwn(links.upgradeUrls, feature) ? links.upgradeUrls[feature] : undefined;
  return own ?? sales ?? configured ?? links?.buyUrl ?? null;
}
