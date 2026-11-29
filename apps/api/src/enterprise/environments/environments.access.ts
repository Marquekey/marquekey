import { environments } from "@marquekey/db/enterprise/environments";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray } from "drizzle-orm";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { environmentArchived } from "../../infra/environments.ts";
import { AppError } from "../../infra/errors.ts";

export async function assertEnvironmentExists(deps: Deps, principal: Pick<Principal, "vendorId" | "mode">) {
  const [row] = await deps.db
    .select({ mode: environments.mode })
    .from(environments)
    .where(and(eq(environments.vendorId, principal.vendorId), eq(environments.mode, principal.mode)))
    .limit(1);
  if (!row) {
    throw new AppError("invalid_request", defineMessage("Marquekey-Mode: this environment does not exist"));
  }
}

export async function assertEnvironmentWritable(
  deps: Deps,
  principal: Pick<Principal, "vendorId" | "mode" | "productIds">,
): Promise<string[]> {
  await assertCapabilityEnabled(deps, "products.environments", principal.vendorId);
  const ids = principal.productIds;
  const rows = await deps.db
    .select({ productId: environments.productId, archivedAt: environments.archivedAt })
    .from(environments)
    .where(
      and(
        eq(environments.vendorId, principal.vendorId),
        eq(environments.mode, principal.mode),
        ids ? inArray(environments.productId, [...ids]) : undefined,
      ),
    );
  if (!rows.some((row) => row.archivedAt === null)) {
    throw environmentArchived();
  }
  return rows.filter((row) => row.archivedAt !== null).map((row) => row.productId);
}
