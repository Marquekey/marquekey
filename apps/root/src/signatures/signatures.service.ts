import type { RootSignatureType } from "@marquekey/db/root";
import { rootSignatures } from "@marquekey/db/root";
import { newId } from "@marquekey/platform/ids";
import { desc, eq } from "drizzle-orm";
import { sha256Hex } from "../infra/auth.ts";
import type { Deps } from "../infra/context.ts";
import type { Tx } from "../infra/db.ts";

export async function recordSignature(
  tx: Tx | Deps["db"],
  input: { rootKid: string; typ: RootSignatureType; subject: string; token: string; at: Date; userId: string },
) {
  await tx.insert(rootSignatures).values({
    id: newId("rsig_", input.at),
    rootKid: input.rootKid,
    typ: input.typ,
    subject: input.subject,
    tokenSha256: sha256Hex(input.token),
    signedAt: input.at,
    signedBy: input.userId,
  });
}

export async function listSignatures(deps: Deps, query: { rootKid?: string | undefined; limit: number }) {
  const rows = await deps.db
    .select()
    .from(rootSignatures)
    .where(query.rootKid ? eq(rootSignatures.rootKid, query.rootKid) : undefined)
    .orderBy(desc(rootSignatures.signedAt), desc(rootSignatures.id))
    .limit(query.limit);
  return rows.map((row) => ({
    id: row.id,
    rootKid: row.rootKid,
    typ: row.typ,
    subject: row.subject,
    tokenSha256: row.tokenSha256,
    signedAt: row.signedAt.toISOString(),
  }));
}
