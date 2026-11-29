import { drizzle } from "drizzle-orm/postgres-js";
import { domainCertificates } from "../cloud-domains/cloud-domains.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSealed } from "./values.ts";

export type DomainCertificateRow = typeof domainCertificates.$inferInsert;

export const makeDomainCertificate = defineFactory<DomainCertificateRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "crt_"),
    vendorId: ctx.tenant.vendorId,
    host: `store-${ctx.random.bytes(5).toString("hex")}.example.test`,
    kind: "store",
    status: "active",
    issuerCa: "Fixture CA",
    notAfter: new Date("2026-04-01T00:00:00Z"),
    certPem: "-----BEGIN CERTIFICATE-----\nZml4dHVyZQ==\n-----END CERTIFICATE-----\n",
    keyEnc: fixtureSealed(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(domainCertificates).values(row);
  },
});
