import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { Renewal, StatusBadge } from "@marquekey/ui/license-badges.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeft, KeyRound } from "lucide-react";
import { useEffect } from "react";
import { CreateActivationLink } from "../activate/activate.create.tsx";
import { formatMoney } from "../infra/money.ts";
import { licenseQuery, linksQuery, prefetchLicensePage } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import type { PortalLicenseDetail } from "../infra/types.ts";
import { PortalOff, Unavailable } from "../infra/unavailable.tsx";
import { LicenseActions } from "./license.actions.tsx";
import { LicenseActivations } from "./license.activations.tsx";
import { LicenseDownloadsLink } from "./license.downloads.tsx";
import { LicenseKey } from "./license.key.tsx";
import { LicensePlan } from "./license.plan.tsx";
import { LicenseSupport } from "./license.support.tsx";
import { LicenseTrial } from "./license.trial.tsx";
import { LicenseUsageLink } from "./license.usage.tsx";
import { paymentFailure } from "./license-state.ts";

export const route = "/$slug/licenses/$licenseId";

function Alerts({ license }: { license: PortalLicenseDetail }) {
  const failure = paymentFailure(license);
  const scheduled = license.scheduledChange;
  return (
    <>
      {failure && (
        <Notice tone="warning">
          <Trans>The last payment failed: {failure}</Trans>
        </Notice>
      )}
      {scheduled && (
        <Notice tone="info">
          <Trans>
            Your plan changes to {plural(scheduled.instances, { one: "# instance", other: "# instances" })} on{" "}
            {formatDate(scheduled.effectiveAt)}.
          </Trans>
        </Notice>
      )}
      {!license.isManager && (
        <Notice tone="info">
          <Trans>You can view this license. Ask a manager of {license.customer.name} to change it.</Trans>
        </Notice>
      )}
    </>
  );
}

function Summary({ license }: { license: PortalLicenseDetail }) {
  const price =
    license.priceAmount !== null && license.interval !== null
      ? formatMoney(license.priceAmount, license.currency)
      : null;
  return (
    <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-muted-foreground">
          <Trans>Status</Trans>
        </dt>
        <dd className="mt-1">
          <StatusBadge license={license} />
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          <Trans>Renewal</Trans>
        </dt>
        <dd className="mt-1 font-medium">
          <Renewal license={license} />
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          <Trans>Instances</Trans>
        </dt>
        <dd className="mt-1 font-medium tabular-nums">{license.maxActivations}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          <Trans>Company</Trans>
        </dt>
        <dd className="mt-1 font-medium" translate="no">
          {license.customer.name}
        </dd>
      </div>
      {price && (
        <div>
          <dt className="text-muted-foreground">
            <Trans>Price</Trans>
          </dt>
          <dd className="mt-1 font-medium tabular-nums">{price}</dd>
        </div>
      )}
    </dl>
  );
}

function Detail({ licenseId }: { licenseId: string }) {
  const { t } = useLingui();
  const query = useQuery(licenseQuery(licenseId));
  if (query.isPending || query.isError) {
    return query.isError ? <Unavailable error={query.error} /> : <LoadingOrError error={null} />;
  }
  const license = query.data;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`${license.product.name} · License`}</title>
      <Link to="/" className="inline-flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground">
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>All licenses</Trans>
      </Link>
      <PageHeader icon={KeyRound} title={license.product.name} description={license.planName} />
      <Alerts license={license} />
      <Summary license={license} />
      <LicenseTrial license={license} />
      <LicenseActions license={license} />
      <LicensePlan license={license} />
      <LicenseUsageLink license={license} />
      <LicenseDownloadsLink license={license} />
      <LicenseActivations license={license} />
      <CreateActivationLink license={license} />
      <div className="grid gap-4 md:grid-cols-2">
        <LicenseKey license={license} />
        <LicenseSupport license={license} />
      </div>
    </div>
  );
}

function Gate({ slug, licenseId }: { slug: string; licenseId: string }) {
  const links = useQuery(linksQuery(slug));
  if (links.data && links.data.portalUrl === null) {
    return <PortalOff />;
  }
  return <Detail licenseId={licenseId} />;
}

export function Page() {
  const { slug, licenseId } = useParams({ strict: false }) as { slug: string; licenseId: string };
  const queryClient = useQueryClient();
  useEffect(() => {
    void prefetchLicensePage(queryClient, licenseId);
  }, [queryClient, licenseId]);
  return <SignedIn>{() => <Gate slug={slug} licenseId={licenseId} />}</SignedIn>;
}
