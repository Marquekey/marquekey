import { drizzle } from "drizzle-orm/postgres-js";
import { portalOfflineUploads } from "../portal/portal.schema.ts";
import type { OfflineRequestRow } from "./activations.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { StoreCustomerRow } from "./store-users.factory.ts";

export type PortalOfflineUploadRow = typeof portalOfflineUploads.$inferInsert;

export const makePortalOfflineUpload = defineFactory<
  PortalOfflineUploadRow,
  { storeCustomer: StoreCustomerRow; offlineRequest: OfflineRequestRow } & Partial<PortalOfflineUploadRow>
>({
  build: (ctx, { storeCustomer, offlineRequest, ...overrides }) => ({
    id: fixtureId(ctx.random, "pou_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    storeCustomerId: storeCustomer.id,
    offlineRequestId: offlineRequest.id,
    kind: offlineRequest.kind,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(portalOfflineUploads).values(row);
  },
});
