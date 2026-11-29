import { createHash } from "node:crypto";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeReportRun } from "@marquekey/db/testing/reports.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { reportRunAad } from "./reports.runs.ts";

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const id = fixtureId(ctx.random, "rpr_");
  const csv = "month\n";
  const bytesEnc = ctx.seal ? await ctx.seal(csv, reportRunAad({ id })) : undefined;
  await makeReportRun(ctx, {
    id,
    ...(bytesEnc
      ? {
          status: "ready",
          bytesEnc,
          fileSha256: createHash("sha256").update(csv).digest("hex"),
          expiresAt: new Date("2099-01-01T00:00:00Z"),
        }
      : {}),
  });
  await makeReportRun(ctx, { schedule: "0 9 * * 1" });
}
