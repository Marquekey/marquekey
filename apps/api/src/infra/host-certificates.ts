import { z } from "@hono/zod-openapi";
import type { Db } from "@marquekey/db";
import { CERTIFICATE_STATUSES, domainCertificates } from "@marquekey/db/cloud-domains";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Tx } from "./context.ts";

export const HostCertificate = z
  .object({
    status: z.enum(CERTIFICATE_STATUSES),
    lastError: z.string().nullable(),
    retryAfter: z.string().nullable(),
    notAfter: z.string().nullable(),
  })
  .nullable()
  .openapi("HostCertificate");

export interface HostCertificateView {
  status: (typeof CERTIFICATE_STATUSES)[number];
  lastError: string | null;
  retryAfter: string | null;
  notAfter: string | null;
}

export async function certificatesOfHosts(
  db: Db | Tx,
  vendorId: string,
  hosts: readonly string[],
): Promise<Map<string, HostCertificateView>> {
  const found = new Map<string, HostCertificateView>();
  if (hosts.length === 0) {
    return found;
  }
  const rows = await db
    .select()
    .from(domainCertificates)
    .where(and(eq(domainCertificates.vendorId, vendorId), inArray(domainCertificates.host, [...hosts])))
    .orderBy(desc(domainCertificates.createdAt), desc(domainCertificates.id));
  for (const row of rows) {
    if (!found.has(row.host)) {
      found.set(row.host, {
        status: row.status,
        lastError: row.lastError,
        retryAfter: row.retryAfter?.toISOString() ?? null,
        notAfter: row.notAfter?.toISOString() ?? null,
      });
    }
  }
  return found;
}
