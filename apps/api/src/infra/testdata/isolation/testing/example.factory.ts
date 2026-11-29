import { defineFactory, fixtureId } from "@marquekey/db/testing/fixtures";

export const vendorFactory = defineFactory({
  build: (ctx) => ({ id: ctx.tenant.vendorId }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into example_vendors ${ctx.sql(row)} on conflict do nothing`;
  },
});

export const productFactory = defineFactory({
  build: (ctx) => ({ id: ctx.tenant.productId, vendor_id: ctx.tenant.vendorId }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into example_products ${ctx.sql(row)}`;
  },
});

export const widgetFactory = defineFactory({
  build: (ctx) => ({
    id: fixtureId(ctx.random, "wid_"),
    vendor_id: ctx.tenant.vendorId,
    product_id: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    reseller_id: ctx.tenant.resellerId,
    name: "widget",
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into widgets ${ctx.sql(row)}`;
  },
});

export const customerFactory = defineFactory({
  build: (ctx) => ({
    id: fixtureId(ctx.random, "cus_"),
    vendor_id: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    reseller_id: ctx.tenant.resellerId,
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into example_customers ${ctx.sql(row)}`;
  },
});

export const licenseFactory = defineFactory<
  { id: string; vendor_id: string; mode: string; reseller_id: string | null; customer_id: string },
  { customer_id: string }
>({
  build: (ctx, parent) => ({
    id: fixtureId(ctx.random, "lic_"),
    vendor_id: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    reseller_id: ctx.tenant.resellerId,
    customer_id: parent.customer_id,
  }),
  insert: async (ctx, row) => {
    await ctx.sql`insert into example_licenses ${ctx.sql(row)}`;
  },
});
