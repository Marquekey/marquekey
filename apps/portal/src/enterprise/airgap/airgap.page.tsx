import { Trans, useLingui } from "@lingui/react/macro";
import { batchFailures } from "@marquekey/ui/batch-output.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Notice } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { ChevronLeft, Download, FileUp, Layers3 } from "lucide-react";
import { useId, useState } from "react";
import { useAllPages } from "../../infra/all-pages.ts";
import { api } from "../../infra/api.ts";
import { downloadText } from "../../infra/download.ts";
import { licensesQuery, linksQuery } from "../../infra/queries.ts";
import { SignedIn } from "../../infra/session.tsx";
import type { PortalLicense } from "../../infra/types.ts";
import { ContactLink, PortalOff, Unavailable } from "../../infra/unavailable.tsx";

export const route = "/$slug/offline/batch";

interface PortalBatch {
  id: string;
  requestCount: number;
  okCount: number;
  errorCount: number;
  output: string;
}

const BATCH_MAX_BYTES = 256 * 1024 * 1024;
function licenseLabel(license: PortalLicense) {
  return `${license.planName} · ${license.customer.name}`;
}

function Answer({ batch }: { batch: PortalBatch }) {
  const failures = batchFailures(batch.output);
  return (
    <div className="flex flex-col gap-3">
      <Notice tone={batch.errorCount === 0 ? "success" : "warning"}>
        <Trans>
          {batch.okCount} of {batch.requestCount} requests were processed. The answer file was downloaded: copy it to
          your isolated network.
        </Trans>
      </Notice>
      {failures.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {failures.map((failure) => (
            <li key={failure.code} className="flex items-baseline gap-2">
              <span className="font-medium tabular-nums">{failure.count}</span>
              <code translate="no" className="text-muted-foreground">
                {failure.code}
              </code>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button variant="outline" onClick={() => downloadText(`${batch.id}.mkbatch`, batch.output)}>
          <Download aria-hidden="true" />
          <Trans>Download again</Trans>
        </Button>
      </div>
    </div>
  );
}

function BatchUpload({
  licenses,
  initialLicenseId,
}: {
  licenses: readonly PortalLicense[];
  initialLicenseId: string | null;
}) {
  const { t } = useLingui();
  const licenseFieldId = useId();
  const fileId = useId();
  const [chosen, setChosen] = useState(initialLicenseId ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [isTooLarge, setIsTooLarge] = useState(false);
  const licenseId = licenses.some((license) => license.id === chosen) ? chosen : (licenses[0]?.id ?? "");
  const upload = useMutation({
    mutationFn: async (input: File) =>
      api<PortalBatch>("POST", `/v1/portal/licenses/${encodeURIComponent(licenseId)}/offline/batches`, {
        file: await input.text(),
      }),
    onSuccess: (batch) => {
      setFile(null);
      downloadText(`${batch.id}.mkbatch`, batch.output);
    },
  });
  return (
    <div className="flex flex-col gap-4">
      {licenses.length > 1 && (
        <Field label={t`License`} htmlFor={licenseFieldId}>
          <Select id={licenseFieldId} value={licenseId} onChange={(event) => setChosen(event.target.value)}>
            {licenses.map((license) => (
              <option key={license.id} value={license.id}>
                {licenseLabel(license)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Dropzone
        id={fileId}
        accept=".mkbatch,.jsonl,.txt,text/plain"
        icon={FileUp}
        file={file}
        isPending={upload.isPending}
        title={<Trans>Drop the batch file, or choose it</Trans>}
        hint={<Trans>One offline request per line, all of them for this license.</Trans>}
        onFile={(chosenFile) => {
          const tooLarge = chosenFile.size > BATCH_MAX_BYTES;
          setIsTooLarge(tooLarge);
          setFile(tooLarge ? null : chosenFile);
        }}
        onClear={() => {
          setFile(null);
          setIsTooLarge(false);
        }}
      />
      {isTooLarge && (
        <p role="alert" className="text-destructive text-sm">
          <Trans>This file is too large for a batch. Split the requests into smaller batches.</Trans>
        </p>
      )}
      <FormError error={upload.error} />
      {upload.data && <Answer batch={upload.data} />}
      <div>
        <Button disabled={file === null} isLoading={upload.isPending} onClick={() => file && upload.mutate(file)}>
          {upload.isPending ? <Trans>Processing requests…</Trans> : <Trans>Process batch</Trans>}
        </Button>
      </div>
    </div>
  );
}

function Batch({ slug }: { slug: string }) {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { license?: string };
  const query = useAllPages(licensesQuery(slug));
  if (!query.complete) {
    return query.isError ? <Unavailable error={query.error} /> : <LoadingOrError error={null} />;
  }
  const eligible = query.items.filter((license) => license.canUploadOffline);
  const productName = query.items[0]?.product.name ?? slug;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`${productName} · Upload a batch`}</title>
      <Link
        to="/$slug/offline"
        params={{ slug }}
        className="inline-flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        <Trans>Activate without network</Trans>
      </Link>
      <PageHeader
        icon={Layers3}
        title={t`Upload a batch`}
        description={t`For many machines without network: send all their requests in one file and get one file with every answer.`}
      />
      {eligible.length === 0 ? (
        <EmptyState
          icon={Layers3}
          title={t`Batches are not available here`}
          description={<Trans>None of your licenses for this product can be activated without network here.</Trans>}
          action={<ContactLink />}
        />
      ) : (
        <section className="rounded-xl border bg-card p-5 sm:p-6" aria-label={t`Batch file`}>
          <BatchUpload licenses={eligible} initialLicenseId={search.license ?? null} />
        </section>
      )}
    </div>
  );
}

function Gate({ slug }: { slug: string }) {
  const links = useQuery(linksQuery(slug));
  if (links.data && links.data.portalUrl === null) {
    return <PortalOff />;
  }
  return <Batch slug={slug} />;
}

export function Page() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  return <SignedIn>{() => <Gate slug={slug} />}</SignedIn>;
}
