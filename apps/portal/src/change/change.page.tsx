import { Trans, useLingui } from "@lingui/react/macro";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeft, Lock, Repeat } from "lucide-react";
import { useEffect } from "react";
import { changeOptionsQuery, licenseQuery, prefetchChangePage } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import type { PortalLicenseDetail } from "../infra/types.ts";
import { Unavailable } from "../infra/unavailable.tsx";
import { ExtensionForm, SupportForm } from "./change.perpetual.tsx";
import { SubscriptionChangeForm } from "./change.subscription.tsx";

export const route = "/$slug/licenses/$licenseId/change";

function Options({ license }: { license: PortalLicenseDetail }) {
  const { t } = useLingui();
  const options = useQuery(changeOptionsQuery(license.id));
  if (!(license.canChange || license.canExtend || license.canAddSupport)) {
    if (license.scheduledChange) {
      return (
        <Notice tone="info">
          <Trans>A change is scheduled for {formatDate(license.scheduledChange.effectiveAt)}.</Trans>
        </Notice>
      );
    }
    return (
      <EmptyState
        icon={Lock}
        title={t`This license cannot be changed here`}
        description={
          license.isManager ? (
            <Trans>Its plan has no changes available online right now. Contact us if you need one.</Trans>
          ) : (
            <Trans>Only managers can change a license. Ask a manager of {license.customer.name}.</Trans>
          )
        }
      />
    );
  }
  if (options.isPending || options.isError) {
    return options.isError ? <Unavailable error={options.error} /> : <LoadingOrError error={null} />;
  }
  return (
    <div className="flex flex-col gap-6">
      {license.canChange && <SubscriptionChangeForm license={license} options={options.data} />}
      {license.canExtend && <ExtensionForm license={license} options={options.data} />}
      {license.canAddSupport && <SupportForm license={license} options={options.data} />}
    </div>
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
    <div className="mx-auto flex max-w-xl flex-col gap-6">
      <title>{t`Change plan`}</title>
      <Link
        to="/$slug/licenses/$licenseId"
        params={{ slug: license.product.slug, licenseId: license.id }}
        className="inline-flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>Back to the license</Trans>
      </Link>
      <PageHeader icon={Repeat} title={t`Change plan`} description={`${license.product.name} · ${license.planName}`} />
      <Options license={license} />
    </div>
  );
}

export function Page() {
  const { licenseId } = useParams({ strict: false }) as { licenseId: string };
  const queryClient = useQueryClient();
  useEffect(() => {
    void prefetchChangePage(queryClient, licenseId);
  }, [queryClient, licenseId]);
  return <SignedIn>{() => <Detail licenseId={licenseId} />}</SignedIn>;
}
