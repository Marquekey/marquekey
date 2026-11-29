import { contacts } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { newId } from "@marquekey/platform/ids";
import { eq } from "drizzle-orm";
import type { Harness } from "../../infra/testing.ts";

export interface SentMail {
  id: string;
  status: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export async function mailsOf(harness: Harness, vendorId: string): Promise<SentMail[]> {
  const rows = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  const mails = await Promise.all(
    rows.map(async (row) => {
      const payload = JSON.parse(
        await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`),
      ) as { to: string; subject: string; text: string; html: string };
      return { id: row.id, status: row.status, ...payload };
    }),
  );
  return mails.sort((a, b) => a.id.localeCompare(b.id));
}

export async function addContact(
  harness: Harness,
  license: { vendorId: string; mode: string; customerId: string },
  input: { email: string; locale?: string; portalRole?: "manager" | "viewer" },
) {
  await harness.db.insert(contacts).values({
    id: newId("con_", harness.clock.now()),
    vendorId: license.vendorId,
    mode: license.mode,
    customerId: license.customerId,
    email: input.email,
    locale: input.locale ?? "en",
    portalRole: input.portalRole ?? "manager",
    createdAt: harness.clock.now(),
  });
}
