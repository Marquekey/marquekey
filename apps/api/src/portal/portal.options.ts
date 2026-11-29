import { z } from "@hono/zod-openapi";
import { INTERVALS } from "@marquekey/db/store-settings";
import type { BaseDeps } from "../infra/context.ts";
import { storeChangeOptions } from "../store/store.catalog.ts";
import {
  type PortalRequest,
  perpetualExtensionOffer,
  portalBuyer,
  portalLicenseRow,
  storeScopeOf,
} from "./portal.service.ts";

export const PortalChangeOptions = z
  .object({
    currency: z.string(),
    instancesMax: z.number().int(),
    intervals: z.array(
      z.object({ interval: z.enum(INTERVALS), months: z.number().int(), discountPercent: z.number().int() }),
    ),
    supportLevels: z.array(
      z.object({
        slug: z.string(),
        rank: z.number().int(),
        name: z.string(),
        channels: z.string().nullable(),
        monthlyAmount: z.number().int(),
      }),
    ),
    perpetualAddons: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        unitOnce: z.number().int(),
        maxUnits: z.number().int(),
        units: z.number().int(),
      }),
    ),
  })
  .openapi("PortalChangeOptions");

export async function portalChangeOptions(deps: BaseDeps, request: PortalRequest, licenseId: string) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  const options = await storeChangeOptions(deps.db, storeScopeOf(row), portal.buyer.locale);
  if (row.license.term !== "perpetual") {
    return { ...options, perpetualAddons: [] };
  }
  const extension = await perpetualExtensionOffer(deps, row, portal.buyer.locale);
  return { ...options, instancesMax: extension.instancesMax, perpetualAddons: extension.addons };
}
