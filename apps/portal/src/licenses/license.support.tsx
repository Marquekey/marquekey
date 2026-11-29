import { Trans } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LifeBuoy } from "lucide-react";
import { changeOptionsQuery } from "../infra/queries.ts";
import type { PortalLicense } from "../infra/types.ts";
import { ContactLink } from "../infra/unavailable.tsx";

export function LicenseSupport({ license }: { license: PortalLicense }) {
  const options = useQuery(changeOptionsQuery(license.id)).data;
  const level = options?.supportLevels.find((entry) => entry.slug === license.supportLevel);
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="support-title">
      <h2 id="support-title" className="flex items-center gap-2 font-semibold">
        <LifeBuoy aria-hidden="true" className="size-4 text-ring" />
        <Trans>Support</Trans>
      </h2>
      <p className="text-sm">
        <span className="font-medium">{level?.name ?? license.supportLevel}</span>
        {level?.channels && <span className="text-muted-foreground"> · {level.channels}</span>}
      </p>
      <div className="flex flex-wrap gap-2">
        {license.canAddSupport && (
          <Link
            to="/$slug/licenses/$licenseId/change"
            params={{ slug: license.product.slug, licenseId: license.id }}
            className={buttonVariants({ variant: "default" })}
          >
            <Trans>Add support</Trans>
          </Link>
        )}
        <ContactLink />
      </div>
    </section>
  );
}
