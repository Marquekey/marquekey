import { storeUrls } from "@marquekey/contracts/public";
import type { Db, Tx } from "@marquekey/db";
import type { BaseDeps } from "../infra/context.ts";
import { defaultSiteBases } from "../infra/site-urls.ts";

export interface LinkPlace {
  vendorId: string;
  productId: string;
  mode: "test" | "live";
  slug: string;
}

export async function paymentLinkUrl(
  deps: Pick<BaseDeps, "config" | "now">,
  db: Db | Tx,
  place: LinkPlace,
  token: string,
) {
  const owner = {
    vendorId: place.vendorId,
    resellerId: null,
    brandId: null,
    productId: place.productId,
    mode: place.mode,
  };
  const bases = await defaultSiteBases(deps, db, owner);
  return storeUrls(bases.store, place.slug, place.mode).paymentLink(token);
}
