import { roots } from "@marquekey/db/trust";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNotNull } from "drizzle-orm";
import type { GoLiveCheck } from "../infra/go-live.ts";

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "live_root",
    owner: "trust",
    label: defineMessage("The root of live mode is created"),
    required: async () => true,
    done: async (deps, { vendorId, product }) => {
      const [row] = await deps.db
        .select({ id: roots.id })
        .from(roots)
        .where(
          and(
            eq(roots.vendorId, vendorId),
            eq(roots.productId, product.id),
            eq(roots.mode, "live"),
            eq(roots.status, "active"),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
  },
  {
    id: "root_backup",
    owner: "trust",
    label: defineMessage("The backup of the live root is downloaded"),
    required: async () => false,
    done: async (deps, { vendorId, product }) => {
      const [row] = await deps.db
        .select({ id: roots.id })
        .from(roots)
        .where(
          and(
            eq(roots.vendorId, vendorId),
            eq(roots.productId, product.id),
            eq(roots.mode, "live"),
            isNotNull(roots.backupDownloadedAt),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
  },
];
