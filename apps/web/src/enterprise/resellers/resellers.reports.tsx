import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { formatNumber } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileCheck } from "lucide-react";
import { useId, useState } from "react";
import { capabilitiesQuery } from "../../capabilities/capabilities.queries.ts";
import { api, apiText } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import { downloadFile } from "../../infra/download.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { useMode } from "../../infra/mode.ts";
import { itemsOf } from "../../infra/paged.ts";
import {
  type EmissionReport,
  type EmissionReportSource,
  type EmissionReportStatus,
  emissionReportsQuery,
  RESELLERS_KEY,
  type Reseller,
  resellersQuery,
} from "./resellers.queries.ts";

const STATUS_TONES = {
  valid: "success",
  invalid: "destructive",
  superseded: "neutral",
} as const satisfies Record<EmissionReportStatus, string>;

function useReportLabels() {
  const { t } = useLingui();
  const status: Record<EmissionReportStatus, string> = {
    valid: t`Verified`,
    invalid: t`Rejected`,
    superseded: t`Replaced`,
  };
  const source: Record<EmissionReportSource, string> = {
    generated: t`Signed here`,
    uploaded: t`Uploaded`,
    pulled: t`From its server`,
  };
  const failure: Record<string, string> = {
    bad_signature: t`The signature does not match its content`,
    unknown_root: t`Not signed under a root of this product`,
    reseller_mismatch: t`Signed for or by another reseller`,
    issuer_revoked: t`Its issuer was revoked`,
    issuer_expired: t`Its certificate ended`,
    not_yet_valid: t`The month was not closed`,
    malformed: t`It is not a readable report`,
  };
  return { status, source, failure };
}

function ReportRow({ report }: { report: EmissionReport }) {
  const labels = useReportLabels();
  const { failureCode } = report;
  return (
    <TableRow>
      <Td className="font-medium tabular-nums">{report.period}</Td>
      <Td>
        <Badge tone={STATUS_TONES[report.status]} hasGlyph>
          {labels.status[report.status]}
        </Badge>
        {failureCode ? (
          <span className="mt-1 block text-muted-foreground text-xs">{labels.failure[failureCode] ?? failureCode}</span>
        ) : null}
      </Td>
      <Td align="end" className="tabular-nums">
        {report.data ? formatNumber(report.data.licenses.active) : "-"}
      </Td>
      <Td align="end" className="tabular-nums">
        {report.data ? formatNumber(report.data.licenses.createdInPeriod) : "-"}
      </Td>
      <Td align="end" className="tabular-nums">
        {report.data ? formatNumber(report.data.activations.active) : "-"}
      </Td>
      <Td className="text-muted-foreground text-sm">{labels.source[report.source]}</Td>
    </TableRow>
  );
}

function UploadForm({ reseller, onDone }: { reseller: Reseller; onDone: () => Promise<void> }) {
  const { t } = useLingui();
  const bundleId = useId();
  const [bundle, setBundle] = useState("");
  const upload = useMutation({
    mutationFn: () => api("POST", `/v1/resellers/${reseller.id}/emission-reports`, { bundle: bundle.trim() }),
    onSuccess: () => setBundle(""),
    onSettled: onDone,
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        upload.mutate();
      }}
    >
      <Field label={t`Signed report`} htmlFor={bundleId} error={fieldMessageOf(upload.error, "bundle")}>
        <Textarea
          id={bundleId}
          name="bundle"
          required
          isCode
          rows={4}
          spellCheck={false}
          autoComplete="off"
          value={bundle}
          onChange={(event) => setBundle(event.target.value)}
        />
      </Field>
      <FormError error={upload.error} />
      <Button type="submit" variant="outline" className="self-end" isLoading={upload.isPending}>
        <Trans>Verify and save</Trans>
      </Button>
    </form>
  );
}

function PullForm({ reseller, onDone }: { reseller: Reseller; onDone: () => Promise<void> }) {
  const { t } = useLingui();
  const periodId = useId();
  const [period, setPeriod] = useState("");
  const pull = useMutation({
    mutationFn: () => api("POST", `/v1/resellers/${reseller.id}/emission-reports/pull`, { period }),
    onSettled: onDone,
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        pull.mutate();
      }}
    >
      <Field label={t`Month`} htmlFor={periodId} error={fieldMessageOf(pull.error, "period")}>
        <Input id={periodId} type="month" required value={period} onChange={(event) => setPeriod(event.target.value)} />
      </Field>
      <FormError error={pull.error} />
      <Button type="submit" variant="outline" className="self-end" isLoading={pull.isPending}>
        <Trans>Bring report</Trans>
      </Button>
    </form>
  );
}

function PullSettingsForm({ reseller, onDone }: { reseller: Reseller; onDone: () => Promise<void> }) {
  const { t } = useLingui();
  const urlId = useId();
  const keyId = useId();
  const [url, setUrl] = useState(reseller.reportPullUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api("PUT", `/v1/resellers/${reseller.id}/report-pull`, { url: url.trim(), apiKey: apiKey.trim() }),
    onSuccess: async () => {
      setApiKey("");
      await onDone();
    },
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field label={t`Address of its server`} htmlFor={urlId} error={fieldMessageOf(save.error, "url")}>
        <Input
          id={urlId}
          name="url"
          type="url"
          required
          spellCheck={false}
          autoComplete="off"
          placeholder="https://licenses.partner.example"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <Field
        label={t`API key of its server`}
        htmlFor={keyId}
        error={fieldMessageOf(save.error, "apiKey")}
        hint={t`Read-only key with the scope resellers:read. It is stored encrypted and never shown again.`}
      >
        <Input
          id={keyId}
          name="apiKey"
          type="password"
          required
          spellCheck={false}
          autoComplete="off"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </Field>
      <FormError error={save.error} />
      <Button type="submit" variant="outline" className="self-end" isLoading={save.isPending}>
        <Trans>Save connection</Trans>
      </Button>
    </form>
  );
}

function ReportsActions({ reseller, onDone }: { reseller: Reseller; onDone: () => Promise<void> }) {
  const isOwnServer = reseller.topology === "server";
  return (
    <div className="flex flex-col gap-6">
      {isOwnServer && reseller.reportPullUrl !== null && (
        <section className="flex flex-col gap-3">
          <h3 className="font-medium text-sm">
            <Trans>Bring it from its server</Trans>
          </h3>
          <PullForm reseller={reseller} onDone={onDone} />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h3 className="font-medium text-sm">
          <Trans>Upload a report</Trans>
        </h3>
        <UploadForm reseller={reseller} onDone={onDone} />
      </section>
      {isOwnServer && (
        <section className="flex flex-col gap-3">
          <h3 className="font-medium text-sm">
            <Trans>Connect to its server</Trans>
          </h3>
          <PullSettingsForm key={reseller.reportPullUrl} reseller={reseller} onDone={onDone} />
        </section>
      )}
    </div>
  );
}

function ReportsContent({ reseller }: { reseller: Reseller }) {
  const { t } = useLingui();
  const canManage = useCan("emission_reports:manage");
  const queryClient = useQueryClient();
  const capabilities = useQuery(capabilitiesQuery);
  const isLocked =
    capabilities.data?.items.find((item) => item.capability === "resellers.reports")?.status === "locked";
  const reports = useInfiniteQuery(emissionReportsQuery(reseller.id));
  const items = itemsOf(reports.data);
  const refresh = () => queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
  const exportCsv = useMutation({
    mutationFn: async () => {
      const text = await apiText(`/v1/resellers/${reseller.id}/emission-reports/export`);
      downloadFile(`emission-reports-${reseller.slug}.csv`, text, "text/csv");
    },
  });
  return (
    <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-4">
        {isLocked && (
          <Notice tone="warning">
            <Trans>
              Your Marquekey license does not include emission reports. The ones you received stay here and can be
              exported; new ones are not verified.
            </Trans>
          </Notice>
        )}
        <Table label={t`Emission reports`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Month</Trans>
              </Th>
              <Th>
                <Trans>Verification</Trans>
              </Th>
              <Th align="end">
                <Trans>Active licenses</Trans>
              </Th>
              <Th align="end">
                <Trans>Created</Trans>
              </Th>
              <Th align="end">
                <Trans>Activations</Trans>
              </Th>
              <Th>
                <Trans>Received</Trans>
              </Th>
            </tr>
          </TableHead>
          <tbody>
            <TableState
              columns={6}
              isLoading={reports.isPending}
              error={reports.error}
              isEmpty={items.length === 0}
              emptyIcon={FileCheck}
              emptyTitle={t`No reports yet`}
              emptyDescription={
                reseller.topology === "tenant"
                  ? t`This server signs the report of each closed month on the first day of the next one.`
                  : t`Upload the report of a closed month, or connect to its server to bring it.`
              }
            />
            {items.map((report) => (
              <ReportRow key={report.id} report={report} />
            ))}
          </tbody>
        </Table>
        <LoadMore list={reports} />
        <FormError error={exportCsv.error} />
        <div>
          <Button variant="outline" isLoading={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download aria-hidden="true" className="size-4" />
            <Trans>Export CSV</Trans>
          </Button>
        </div>
      </div>
      {canManage && !isLocked ? <ReportsActions reseller={reseller} onDone={refresh} /> : null}
    </div>
  );
}

export function EmissionReportsDialog({ resellerId, onClose }: { resellerId: string | null; onClose: () => void }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const resellers = useInfiniteQuery(resellersQuery(mode));
  const reseller = itemsOf(resellers.data).find((item) => item.id === resellerId) ?? null;
  return (
    <Dialog
      open={reseller !== null}
      onClose={onClose}
      size="screen"
      title={t`Emission reports of ${reseller?.name ?? ""}`}
      description={t`What it reported each month, signed by its issuer. Use these numbers to calculate royalties.`}
    >
      {reseller ? <ReportsContent key={reseller.id} reseller={reseller} /> : null}
    </Dialog>
  );
}
