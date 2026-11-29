import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Renewal, StatusBadge } from "@marquekey/ui/license-badges.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight, KeyRound } from "lucide-react";
import { hasStatus } from "../infra/api.ts";
import { licensesQuery, linksQuery } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import { useSiteText } from "../infra/texts.ts";
import type { PortalLicense } from "../infra/types.ts";
import { PortalOff, Unavailable } from "../infra/unavailable.tsx";
import { paymentFailure } from "./license-state.ts";

function LicenseRow({ license }: { license: PortalLicense }) {
  const failed = paymentFailure(license) !== null;
  return (
    <li>
      <Link
        to="/$slug/licenses/$licenseId"
        params={{ slug: license.product.slug, licenseId: license.id }}
        className="group flex flex-col gap-3 rounded-xl border bg-card p-5 transition-colors hover:border-input"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{license.product.name}</p>
            <p className="truncate text-muted-foreground text-sm">{license.planName}</p>
          </div>
          <StatusBadge license={license} />
        </div>
        <p className="text-muted-foreground text-sm">
          <Renewal license={license} /> · {plural(license.maxActivations, { one: "# instance", other: "# instances" })}
        </p>
        {license.keyPrefix && (
          <p className="text-muted-foreground text-sm">
            <Trans>
              Key <span className="font-mono">{license.keyPrefix}…</span>
            </Trans>
          </p>
        )}
        {failed && (
          <p className="font-medium text-sm text-warning">
            <Trans>The last payment failed</Trans>
          </p>
        )}
        <span className="mt-auto flex items-center gap-1 font-medium text-sm">
          <Trans>Manage</Trans>
          <ChevronRight aria-hidden="true" className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>
    </li>
  );
}

function ProductSection({ name, licenses }: { name: string; licenses: PortalLicense[] }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold text-lg tracking-[-0.01em]">{name}</h2>
      <ul className="grid gap-4 md:grid-cols-2">
        {licenses.map((license) => (
          <LicenseRow key={license.id} license={license} />
        ))}
      </ul>
    </section>
  );
}

function List({ slug }: { slug: string | null }) {
  const { t } = useLingui();
  const query = useInfiniteQuery(licensesQuery(slug));
  if (query.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (query.isError) {
    return hasStatus(query.error, 404) ? <PortalOff /> : <Unavailable error={query.error} />;
  }
  const licenses = query.data.pages.flatMap((page) => page.data);
  if (licenses.length === 0) {
    return (
      <EmptyState
        icon={KeyRound}
        title={t`No licenses yet`}
        description={<Trans>When you buy a plan, its license appears here. The key is also sent to your email.</Trans>}
      />
    );
  }
  const groups = new Map<string, PortalLicense[]>();
  for (const license of licenses) {
    groups.set(license.product.id, [...(groups.get(license.product.id) ?? []), license]);
  }
  return (
    <div className="flex flex-col gap-8">
      {[...groups].map(([id, group]) => (
        <ProductSection key={id} name={group[0]?.product.name ?? ""} licenses={group} />
      ))}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          isLoading={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </div>
  );
}

function SlugGate({ slug }: { slug: string }) {
  const links = useQuery(linksQuery(slug));
  if (links.data && links.data.portalUrl === null) {
    return <PortalOff />;
  }
  return <List slug={slug} />;
}

export function LicensesView({ slug }: { slug: string | null }) {
  const { t } = useLingui();
  const headline = useSiteText("portal.headline");
  return (
    <SignedIn>
      {() => (
        <>
          <title>{t`My licenses`}</title>
          <PageHeader
            icon={KeyRound}
            title={headline ?? t`My licenses`}
            description={t`Manage your keys, instances and plan.`}
          />
          {slug === null ? <List slug={null} /> : <SlugGate slug={slug} />}
        </>
      )}
    </SignedIn>
  );
}
