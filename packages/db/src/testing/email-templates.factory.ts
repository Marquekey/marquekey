import { drizzle } from "drizzle-orm/postgres-js";
import { emailSenders, emailTemplates } from "../email-templates/email-templates.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type EmailTemplateRow = typeof emailTemplates.$inferInsert;

export const makeEmailTemplate = defineFactory<EmailTemplateRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "etp_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    key: "order_ready",
    locale: "en",
    subject: "Your order is ready",
    bodyMd: "Your order for {{product.name}} is ready, {{customer.name}}.",
    updatedBy: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(emailTemplates).values(row).onConflictDoNothing();
  },
});

export type EmailSenderRow = typeof emailSenders.$inferInsert;

export const makeEmailSender = defineFactory<EmailSenderRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    fromAddress: "hello@vendor.example",
    fromName: null,
    host: null,
    port: null,
    security: null,
    username: null,
    passwordEnc: null,
    dkimSelector: null,
    updatedBy: fixtureId(ctx.random, "usr_"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(emailSenders).values(row).onConflictDoNothing();
  },
});
