import { rootKeys } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import { numericDate } from "@marquekey/platform/time";
import { REVOCATION_ENTRIES_MAX, signRevocationList } from "@marquekey/root-signing";
import { eq } from "drizzle-orm";
import type { Deps, SessionUser } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { lockedRootKey, revocationEntries } from "../root-keys/root-keys.service.ts";
import { recordSignature } from "../signatures/signatures.service.ts";

export async function signRevocations(deps: Deps, user: SessionUser, input: { rootKid: string; kids: string[] }) {
  return deps.db.transaction(async (tx) => {
    const { row, signer } = await lockedRootKey(tx, input.rootKid);
    const certified = new Set(row.subs);
    const unknown = input.kids.find((kid) => !certified.has(kid));
    if (unknown) {
      throw new AppError("invalid_request", defineMessage("{kid} was never certified by this root"), { kid: unknown });
    }
    const now = deps.now();
    const entries = await revocationEntries(row);
    const listed = new Set(entries.map((entry) => entry.kid));
    const added = [...new Set(input.kids)].filter((kid) => !listed.has(kid));
    const revoked = [...entries, ...added.map((kid) => ({ kid, at: numericDate(now) }))];
    if (revoked.length > REVOCATION_ENTRIES_MAX) {
      throw new AppError("revocation_list_full", defineMessage("a revocation list holds at most {max} issuers"), {
        max: REVOCATION_ENTRIES_MAX,
      });
    }
    const list = await signRevocationList(signer, {
      product: row.productId,
      previousSeq: row.revocationSeq,
      revoked,
      now: numericDate(now),
    });
    const revokedKids = new Set(revoked.map((entry) => entry.kid));
    const subKeys = Object.fromEntries(Object.entries(row.subKeys).filter(([sub]) => !revokedKids.has(sub)));
    await tx
      .update(rootKeys)
      .set({ revocation: list.token, revocationSeq: list.seq, subKeys })
      .where(eq(rootKeys.kid, row.kid));
    await recordSignature(tx, {
      rootKid: row.kid,
      typ: "revocation+jwt",
      subject: String(list.seq),
      token: list.token,
      at: now,
      userId: user.id,
    });
    return { revocation: list.token, seq: list.seq, revoked: revoked.map((entry) => entry.kid).sort() };
  });
}
