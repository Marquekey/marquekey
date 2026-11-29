import { createHash } from "node:crypto";
import {
  makeAuditChain,
  makeAuditExport,
  makeAuditExportPart,
  makeAuditSettings,
} from "@marquekey/db/testing/audit.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { auditExportPartAad } from "./audit.exports.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await makeAuditSettings(ctx);
  const offset = ctx.random.bytes(2).readUInt16BE(0);
  await makeAuditChain(ctx, { day: new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10) });
  const id = fixtureId(ctx.random, "aex_");
  const part = { auditExportId: id, seq: 0, isLast: true };
  const bytesEnc = ctx.seal ? await ctx.seal("{}\n", auditExportPartAad(part)) : undefined;
  await makeAuditExport(ctx, {
    id,
    ...(bytesEnc ? { status: "ready", fileSha256: createHash("sha256").update("{}\n").digest("hex") } : {}),
  });
  if (bytesEnc) {
    await makeAuditExportPart(ctx, { ...part, bytesEnc });
  }
}
