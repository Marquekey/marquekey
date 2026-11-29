import { Trans, useLingui } from "@lingui/react/macro";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { ChevronLeft, WifiOff } from "lucide-react";
import { useAllPages } from "../infra/all-pages.ts";
import { licensesQuery, linksQuery } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import { ContactLink, PortalOff, Unavailable } from "../infra/unavailable.tsx";
import { OfflineUpload } from "./offline.upload.tsx";

export const route = "/$slug/offline";

function Steps({ productName }: { productName: string }) {
  return (
    <ol className="grid gap-3 text-sm sm:grid-cols-3">
      <li className="flex gap-3 rounded-lg border bg-card p-4">
        <span aria-hidden="true" className="font-semibold text-ring tabular-nums">
          1
        </span>
        <span className="text-pretty">
          <Trans>On the machine, open the license screen of {productName} and create an offline request.</Trans>
        </span>
      </li>
      <li className="flex gap-3 rounded-lg border bg-card p-4">
        <span aria-hidden="true" className="font-semibold text-ring tabular-nums">
          2
        </span>
        <span className="text-pretty">
          <Trans>Bring it here as a file, as text, or by scanning its QR code with this device.</Trans>
        </span>
      </li>
      <li className="flex gap-3 rounded-lg border bg-card p-4">
        <span aria-hidden="true" className="font-semibold text-ring tabular-nums">
          3
        </span>
        <span className="text-pretty">
          <Trans>Copy the file you get back to the machine and install it there.</Trans>
        </span>
      </li>
    </ol>
  );
}

function Offline({ slug }: { slug: string }) {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { license?: string };
  const query = useAllPages(licensesQuery(slug));
  if (!query.complete) {
    return query.isError ? <Unavailable error={query.error} /> : <LoadingOrError error={null} />;
  }
  const all = query.items;
  const eligible = all.filter((license) => license.canUploadOffline);
  const productName = all[0]?.product.name ?? slug;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`${productName} · Activate without network`}</title>
      <Link
        to="/$slug"
        params={{ slug }}
        className="inline-flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>All licenses</Trans>
      </Link>
      <PageHeader
        icon={WifiOff}
        title={t`Activate without network`}
        description={t`For machines that cannot reach the internet: activate, renew or deactivate ${productName} with a request file.`}
      />
      {eligible.length === 0 ? (
        <EmptyState
          icon={WifiOff}
          title={t`Activation without network is not available here`}
          description={
            <Trans>
              None of your licenses for this product can be activated without network from this portal. A manager of
              your company or the provider can help.
            </Trans>
          }
          action={<ContactLink />}
        />
      ) : (
        <>
          <Steps productName={productName} />
          <section className="rounded-xl border bg-card p-5 sm:p-6" aria-label={t`Offline request`}>
            <OfflineUpload licenses={eligible} initialLicenseId={search.license ?? null} />
          </section>
          <p className="text-muted-foreground text-sm">
            <Trans>
              Many machines?{" "}
              <Link to="/$slug/offline/batch" params={{ slug }} className="text-foreground underline">
                Upload them as a batch
              </Link>
              .
            </Trans>
          </p>
        </>
      )}
    </div>
  );
}

function Gate({ slug }: { slug: string }) {
  const links = useQuery(linksQuery(slug));
  if (links.data && links.data.portalUrl === null) {
    return <PortalOff />;
  }
  return <Offline slug={slug} />;
}

export function Page() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  return <SignedIn>{() => <Gate slug={slug} />}</SignedIn>;
}
