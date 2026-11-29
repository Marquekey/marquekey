import { environments } from "@marquekey/db/enterprise/environments";
import { defineMessage } from "@marquekey/i18n";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { and, eq, isNull } from "drizzle-orm";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import type { Deps, TenantScope, Tx } from "./context.ts";
import { AppError } from "./errors.ts";

export async function assertEnvironmentOpen(deps: Deps, tx: Tx, scope: TenantScope) {
  if (!isEnvironmentMode(scope.mode)) {
    return;
  }
  await assertCapabilityEnabled({ ...deps, db: tx }, "products.environments", scope.vendorId);
  const [active] = await tx
    .select({ mode: environments.mode })
    .from(environments)
    .where(
      and(
        eq(environments.vendorId, scope.vendorId),
        eq(environments.productId, scope.productId),
        eq(environments.mode, scope.mode),
        isNull(environments.archivedAt),
      ),
    );
  if (!active) {
    throw environmentArchived();
  }
}

export function environmentArchived() {
  return new AppError("environment_archived", defineMessage("this environment is archived"));
}
