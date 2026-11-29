import { Trans } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BarChart3 } from "lucide-react";
import { usageQuery } from "../infra/queries.ts";
import type { PortalLicense } from "../infra/types.ts";

export function LicenseUsageLink({ license }: { license: PortalLicense }) {
  const usage = useQuery(usageQuery(license.id)).data;
  if (!usage?.isShown || usage.current.length + usage.previous.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="usage-title">
      <h2 id="usage-title" className="flex items-center gap-2 font-semibold">
        <BarChart3 aria-hidden="true" className="size-4 text-ring" />
        <Trans>Usage</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        <Trans>See what this license used in the current period and in the previous ones.</Trans>
      </p>
      <div>
        <Link
          to="/$slug/licenses/$licenseId/usage"
          params={{ slug: license.product.slug, licenseId: license.id }}
          className={buttonVariants({ variant: "outline" })}
        >
          <Trans>See usage</Trans>
        </Link>
      </div>
    </section>
  );
}
