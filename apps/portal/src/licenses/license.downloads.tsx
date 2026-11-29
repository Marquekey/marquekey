import { Trans } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { Link } from "@tanstack/react-router";
import { Download } from "lucide-react";
import type { PortalLicense } from "../infra/types.ts";

export function LicenseDownloadsLink({ license }: { license: PortalLicense }) {
  if (!license.canDownload) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="downloads-title">
      <h2 id="downloads-title" className="flex items-center gap-2 font-semibold">
        <Download aria-hidden="true" className="size-4 text-ring" />
        <Trans>Downloads</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        <Trans>Get the versions of the product that this license includes.</Trans>
      </p>
      <div>
        <Link
          to="/$slug/licenses/$licenseId/downloads"
          params={{ slug: license.product.slug, licenseId: license.id }}
          className={buttonVariants({ variant: "outline" })}
        >
          <Trans>See downloads</Trans>
        </Link>
      </div>
    </section>
  );
}
