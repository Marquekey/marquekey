import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { type BatchFailure, batchFailures } from "@marquekey/ui/batch-output.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime, formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp, Layers3 } from "lucide-react";
import { useId, useState } from "react";
import { useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api, apiText } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import { downloadFile } from "../../infra/download.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../../infra/product-scope.ts";
import { AIRGAP_BATCHES_KEY, type AirgapBatch, airgapBatchesQuery } from "./airgap.queries.ts";

export const route = "/activations/batches";

export const permission: Permission = "licenses:operate";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Air-gapped batches`,
  icon: Layers3,
  capability: "activations.airgapped",
};

const OUTPUT_TYPE = "application/x-ndjson";

async function downloadResult(batch: Pick<AirgapBatch, "id">) {
  const output = await apiText(`/v1/airgap/batches/${batch.id}/result`);
  downloadFile(`${batch.id}.mkbatch`, output, OUTPUT_TYPE);
  return output;
}

function Failures({ failures }: { failures: readonly BatchFailure[] }) {
  return (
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
  );
}

function Processed({ batch, failures }: { batch: AirgapBatch; failures: readonly BatchFailure[] }) {
  return (
    <div className="flex flex-col gap-3">
      <Notice tone={batch.errorCount === 0 ? "success" : "warning"}>
        <Trans>
          {batch.okCount} of {batch.requestCount} requests were processed. The answer file was downloaded: take it to
          the isolated network.
        </Trans>
      </Notice>
      {failures.length > 0 && <Failures failures={failures} />}
    </div>
  );
}

function UploadBatch({ productId }: { productId: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const fileId = useId();
  const canOperate = useCan("licenses:operate");
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async (chosen: File) => {
      const batch = await api<AirgapBatch>("POST", "/v1/airgap/batches", { productId, file: await chosen.text() });
      return { batch, failures: batchFailures(await downloadResult(batch)) };
    },
    onSuccess: async () => {
      setFile(null);
      await queryClient.invalidateQueries({ queryKey: AIRGAP_BATCHES_KEY });
    },
  });
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-label={t`Upload a batch`}>
      <Dropzone
        id={fileId}
        accept=".mkbatch,.jsonl,.txt,text/plain"
        icon={FileUp}
        file={file}
        isPending={upload.isPending}
        title={<Trans>Drop the .mkbatch file, or choose it</Trans>}
        hint={<Trans>One offline request per line. The file is not kept, only the answer to each request.</Trans>}
        onFile={setFile}
        onClear={() => setFile(null)}
      />
      <FormError error={upload.error} />
      {upload.data && <Processed batch={upload.data.batch} failures={upload.data.failures} />}
      <div>
        <Button
          disabled={file === null || !canOperate}
          isLoading={upload.isPending}
          onClick={() => file && upload.mutate(file)}
        >
          {upload.isPending ? <Trans>Processing requests…</Trans> : <Trans>Process batch</Trans>}
        </Button>
      </div>
    </section>
  );
}

function BatchRow({ batch }: { batch: AirgapBatch }) {
  const { t } = useLingui();
  const uploaded = formatDateTime(batch.createdAt);
  const download = useMutation({ mutationFn: () => downloadResult(batch) });
  return (
    <TableRow>
      <Td className="whitespace-nowrap">{uploaded}</Td>
      <Td className="tabular-nums">{formatNumber(batch.requestCount)}</Td>
      <Td className="tabular-nums">{formatNumber(batch.okCount)}</Td>
      <Td className="tabular-nums">{formatNumber(batch.errorCount)}</Td>
      <Td align="end">
        <Button
          variant="ghost"
          aria-label={t`Download the answer of the batch of ${uploaded}`}
          isLoading={download.isPending}
          onClick={() => download.mutate()}
        >
          <Download aria-hidden="true" />
          <Trans>Answer file</Trans>
        </Button>
        <FormError error={download.error} />
      </Td>
    </TableRow>
  );
}

function Batches({ productId }: { productId: string }) {
  const { t } = useLingui();
  const batches = useInfiniteQuery(airgapBatchesQuery(productId));
  const rows = itemsOf(batches.data);
  if (!batches.data) {
    return <LoadingOrError error={batches.error} />;
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Layers3}
        title={t`No batches yet`}
        description={t`Upload the requests of an isolated network as one file and take back one file with every answer.`}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Table label={t`Air-gapped batches`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Uploaded</Trans>
            </Th>
            <Th>
              <Trans>Requests</Trans>
            </Th>
            <Th>
              <Trans>Processed</Trans>
            </Th>
            <Th>
              <Trans>Failed</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Answer</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          {rows.map((batch) => (
            <BatchRow key={batch.id} batch={batch} />
          ))}
        </tbody>
      </Table>
      <LoadMore list={batches} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const pickerId = useId();
  const vendorId = useVendorId();
  const scoped = useProductScope();
  const products = useQuery(productsQuery(vendorId));
  const gate = useCapabilityGate("activations.airgapped");
  const [chosen, setChosen] = useState("");
  const productId = scoped ?? (chosen || products.data?.[0]?.id || "");
  const isLocked = gate.isLocked;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Air-gapped batches`}</title>
      <PageHeader
        icon={Layers3}
        title={t`Air-gapped batches`}
        description={t`Process many offline requests at once. Each one follows the rules of a single request, and one that fails does not stop the others.`}
      />
      {isLocked && (
        <Notice tone="warning">
          <Trans>
            Your license does not include air-gapped activations at scale. Batches still renew and deactivate existing
            instances, but new activations come back as failed.
          </Trans>
        </Notice>
      )}
      <FormError error={gate.error ?? products.error} />
      {scoped === null && (products.data?.length ?? 0) > 1 && (
        <div className="max-w-sm">
          <Field label={t`Product`} htmlFor={pickerId}>
            <Select id={pickerId} value={productId} onChange={(event) => setChosen(event.target.value)}>
              {products.data?.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      {productId === "" ? (
        <LoadingOrError error={products.error} />
      ) : (
        <>
          <UploadBatch productId={productId} />
          <Batches productId={productId} />
        </>
      )}
    </div>
  );
}
