import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatBytes, formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Ban, ChevronLeft, Download, PackageOpen } from "lucide-react";
import { useEffect } from "react";
import { api, hasCode } from "../infra/api.ts";
import { downloadsQuery, licenseQuery } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import type { PortalRelease } from "../infra/types.ts";
import { ContactLink, Unavailable } from "../infra/unavailable.tsx";

export const route = "/$slug/licenses/$licenseId/downloads";

type ReleaseFile = PortalRelease["files"][number];

const DOWNLOAD_PROTOCOLS = new Set(["https:", "http:"]);
const CONTROL_OR_WHITESPACE = /[\p{Cc}\s]/u;

export function signedDownloadHref(url: string): string | null {
  if (CONTROL_OR_WHITESPACE.test(url)) {
    return null;
  }
  try {
    return DOWNLOAD_PROTOCOLS.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

function FileRow({ file, licenseId }: { file: ReleaseFile; licenseId: string }) {
  const { t } = useLingui();
  const start = useMutation({
    mutationFn: async () => {
      const given = await api<{ url: string }>(
        "POST",
        `/v1/portal/artifact-files/${encodeURIComponent(file.id)}/download`,
        { licenseId },
      );
      const href = signedDownloadHref(given.url);
      if (!href) {
        throw new Error(t`The download link is not valid. Try again or contact us.`);
      }
      return href;
    },
    onSuccess: (href) => window.location.assign(href),
  });
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex min-w-0 flex-col">
          <span className="break-all font-medium text-sm" translate="no">
            {file.filename}
          </span>
          <span className="text-muted-foreground text-xs tabular-nums">
            <span translate="no">{file.platform}</span> · {formatBytes(file.size)}
          </span>
        </span>
        <Button
          variant="outline"
          isLoading={start.isPending}
          aria-label={t`Download ${file.filename}`}
          onClick={() => start.mutate()}
        >
          <Download aria-hidden="true" />
          <Trans>Download</Trans>
        </Button>
      </div>
      <p className="break-all font-mono text-muted-foreground text-xs">
        <Trans>SHA-256</Trans> <span translate="no">{file.sha256}</span>
      </p>
      <FormError error={start.error} />
    </li>
  );
}

function ReleaseCard({ release, licenseId }: { release: PortalRelease; licenseId: string }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-semibold" translate="no">
          {release.name} {release.version}
        </h2>
        <Badge tone="outline">
          <span translate="no">{release.channel}</span>
        </Badge>
        {release.publishedAt && (
          <span className="ml-auto text-muted-foreground text-xs tabular-nums">{formatDate(release.publishedAt)}</span>
        )}
      </div>
      {release.notesMd && <p className="whitespace-pre-line text-muted-foreground text-sm">{release.notesMd}</p>}
      <ul className="divide-y">
        {release.files.map((file) => (
          <FileRow key={file.id} file={file} licenseId={licenseId} />
        ))}
      </ul>
    </li>
  );
}

function Releases({ releases, licenseId }: { releases: PortalRelease[]; licenseId: string }) {
  const { t } = useLingui();
  if (releases.length === 0) {
    return (
      <EmptyState
        icon={PackageOpen}
        title={t`Nothing to download yet`}
        description={
          <Trans>When your provider publishes a version that this license includes, it shows up here.</Trans>
        }
      />
    );
  }
  return (
    <ul className="flex flex-col gap-4">
      {releases.map((release) => (
        <ReleaseCard key={release.id} release={release} licenseId={licenseId} />
      ))}
    </ul>
  );
}

function Detail({ licenseId, slug }: { licenseId: string; slug: string }) {
  const { t } = useLingui();
  const license = useQuery(licenseQuery(licenseId));
  const downloads = useQuery(downloadsQuery(licenseId));
  if (license.data && !license.data.canDownload) {
    return (
      <EmptyState
        isPageTitle
        icon={Ban}
        title={t`Downloads are not available here`}
        description={
          <Trans>Your provider has not turned downloads on for this portal. Your license keeps working.</Trans>
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link
              to="/$slug/licenses/$licenseId"
              params={{ slug, licenseId }}
              className={buttonVariants({ variant: "outline" })}
            >
              <Trans>Back to the license</Trans>
            </Link>
            <ContactLink />
          </div>
        }
      />
    );
  }
  if (license.isPending && hasCode(downloads.error, "portal_disabled")) {
    return <LoadingOrError error={null} />;
  }
  if (downloads.isError) {
    return <Unavailable error={downloads.error} />;
  }
  if (!downloads.data) {
    return <LoadingOrError error={null} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Downloads`}</title>
      <Link
        to="/$slug/licenses/$licenseId"
        params={{ slug, licenseId }}
        className="inline-flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>Back to the license</Trans>
      </Link>
      <PageHeader
        icon={Download}
        title={t`Downloads`}
        description={license.data ? license.data.product.name : t`The versions this license includes`}
      />
      <Releases releases={downloads.data.data} licenseId={licenseId} />
    </div>
  );
}

export function Page() {
  const { slug, licenseId } = useParams({ strict: false }) as { slug: string; licenseId: string };
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.prefetchQuery(licenseQuery(licenseId));
  }, [queryClient, licenseId]);
  return <SignedIn>{() => <Detail slug={slug} licenseId={licenseId} />}</SignedIn>;
}
