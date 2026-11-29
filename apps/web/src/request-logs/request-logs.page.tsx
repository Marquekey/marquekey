import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { CREDENTIAL_KINDS, type CredentialKind } from "@marquekey/contracts/primitives";
import { STATUS_CLASSES } from "@marquekey/platform/request-logs/request-logs.contract";
import type { Permission } from "@marquekey/platform/roles";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Sheet } from "@marquekey/ui/sheet.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { useId, useState } from "react";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import {
  NO_FILTERS,
  type RequestLogFilters,
  type RequestLogSummary,
  requestLogQuery,
  requestLogsQuery,
  requestLogsRetentionQuery,
} from "./request-logs.queries.ts";
import { StatusBadge } from "./request-logs.status.tsx";

export const route = "/developers/logs";

export const permission: Permission = "request_logs:read";

export const nav: NavEntry = { section: "developers", label: msg`Request logs`, icon: ScrollText };

const CREDENTIAL_LABELS: Record<CredentialKind, ReturnType<typeof msg>> = {
  cookie: msg`Dashboard`,
  cli: msg`CLI`,
  api_key: msg`API key`,
  instance: msg`Instance`,
};

function Body({ title, value }: { title: string; value: unknown }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold text-sm">{title}</h3>
      <pre
        translate="no"
        className="max-h-80 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed"
      >
        {value === null || value === undefined ? "-" : JSON.stringify(value, null, 2)}
      </pre>
    </section>
  );
}

function LogDetail({ summary, onClose }: { summary: RequestLogSummary | null; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const detail = useQuery(requestLogQuery(summary?.id ?? null));
  const log = detail.data;
  return (
    <Sheet
      open={summary !== null}
      onClose={onClose}
      title={summary ? `${summary.method} ${summary.route}` : ""}
      description={summary ? formatDateTime(summary.at, { dateStyle: "medium", timeStyle: "medium" }) : undefined}
    >
      {summary && (
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">
              <Trans>Status</Trans>
            </dt>
            <dd>
              <StatusBadge status={summary.status} code={summary.code} />
            </dd>
            <dt className="text-muted-foreground">
              <Trans>Path</Trans>
            </dt>
            <dd translate="no" className="break-all font-mono text-xs">
              {summary.path}
            </dd>
            <dt className="text-muted-foreground">
              <Trans>Duration</Trans>
            </dt>
            <dd>{t`${summary.durationMs} ms`}</dd>
            <dt className="text-muted-foreground">
              <Trans>Credential</Trans>
            </dt>
            <dd className="break-all text-xs">
              {i18n._(CREDENTIAL_LABELS[summary.credentialKind])}
              {summary.credentialId && (
                <span translate="no" className="ml-1 font-mono">
                  {summary.credentialId}
                </span>
              )}
            </dd>
            {summary.productId && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Product</Trans>
                </dt>
                <dd translate="no" className="break-all font-mono text-xs">
                  {summary.productId}
                </dd>
              </>
            )}
            {summary.instanceJkt && (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Instance</Trans>
                </dt>
                <dd translate="no" className="break-all font-mono text-xs">
                  {summary.instanceJkt}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">
              <Trans>Request ID</Trans>
            </dt>
            <dd translate="no" className="break-all font-mono text-xs">
              {summary.requestId}
            </dd>
          </dl>
          <p className="text-muted-foreground text-xs">
            <Trans>Secrets, signatures and bundles are replaced by [redacted] before a body is stored.</Trans>
          </p>
          <FormError error={detail.error} />
          {log && (
            <>
              <Body title={t`Headers`} value={log.requestHeaders} />
              <Body title={t`Request`} value={log.requestBody} />
              <Body title={t`Response`} value={log.responseBody} />
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

function Filters({ value, onChange }: { value: RequestLogFilters; onChange: (next: RequestLogFilters) => void }) {
  const { t, i18n } = useLingui();
  const ids = { status: useId(), route: useId(), credential: useId(), license: useId(), instance: useId() };
  const set = (patch: Partial<RequestLogFilters>) => onChange({ ...value, ...patch });
  return (
    <form
      aria-label={t`Filter request logs`}
      className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
      onSubmit={(event) => event.preventDefault()}
    >
      <Field label={t`Status`} htmlFor={ids.status}>
        <Select
          id={ids.status}
          value={value.statusClass}
          onChange={(event) => set({ statusClass: event.target.value })}
        >
          <option value="">{t`Any`}</option>
          {STATUS_CLASSES.map((statusClass) => (
            <option key={statusClass} value={statusClass}>
              {statusClass}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t`Route`} htmlFor={ids.route} hint={t`The exact route template, like /v1/licenses/{id}.`}>
        <Input
          id={ids.route}
          name="route"
          autoComplete="off"
          spellCheck={false}
          placeholder="/v1/licenses"
          value={value.route}
          onChange={(event) => set({ route: event.target.value })}
        />
      </Field>
      <Field label={t`Credential`} htmlFor={ids.credential}>
        <Select
          id={ids.credential}
          value={value.credentialKind}
          onChange={(event) => set({ credentialKind: event.target.value })}
        >
          <option value="">{t`Any`}</option>
          {CREDENTIAL_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {i18n._(CREDENTIAL_LABELS[kind])}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t`License`} htmlFor={ids.license}>
        <Input
          id={ids.license}
          name="license"
          autoComplete="off"
          spellCheck={false}
          placeholder="lic_…"
          value={value.licenseId}
          onChange={(event) => set({ licenseId: event.target.value })}
        />
      </Field>
      <Field label={t`Instance`} htmlFor={ids.instance}>
        <Input
          id={ids.instance}
          name="instance"
          autoComplete="off"
          spellCheck={false}
          placeholder={t`Instance key thumbprint`}
          value={value.instanceJkt}
          onChange={(event) => set({ instanceJkt: event.target.value })}
        />
      </Field>
    </form>
  );
}

export function Page() {
  const { t, i18n } = useLingui();
  const [mode] = useMode();
  const [filters, setFilters] = useState<RequestLogFilters>(NO_FILTERS);
  const [selected, setSelected] = useState<RequestLogSummary | null>(null);
  const settled = useDebouncedValue(filters);
  const logs = useInfiniteQuery({ ...requestLogsQuery(mode, settled), enabled: mode !== "live" });
  const retention = useQuery(requestLogsRetentionQuery(mode));
  const items = itemsOf(logs.data);
  const isFiltered = Object.values(settled).some((value) => value.trim() !== "");
  const days = retention.data?.retentionDays;

  return (
    <>
      <title>{t`Request logs`}</title>
      <PageHeader
        icon={ScrollText}
        title={t`Request logs`}
        description={
          days === undefined
            ? t`Every call your integration makes in Test mode, with secrets removed.`
            : t`Every call your integration makes in Test mode, with secrets removed. Kept for ${days} days.`
        }
        actions={
          isFiltered && (
            <Button variant="outline" onClick={() => setFilters(NO_FILTERS)}>
              <Trans>Clear filters</Trans>
            </Button>
          )
        }
      />
      {mode === "live" ? (
        <EmptyState
          icon={ScrollText}
          title={t`Request logs are only kept in Test mode`}
          description={t`Switch to Test mode to see the calls your integration makes while you build it.`}
        />
      ) : (
        <>
          <Filters value={filters} onChange={setFilters} />
          <Table label={t`Request logs`}>
            <TableHead>
              <tr>
                <Th>
                  <Trans>Time</Trans>
                </Th>
                <Th>
                  <Trans>Request</Trans>
                </Th>
                <Th>
                  <Trans>Status</Trans>
                </Th>
                <Th>
                  <Trans>Credential</Trans>
                </Th>
                <Th align="end">
                  <Trans>Duration</Trans>
                </Th>
              </tr>
            </TableHead>
            <tbody>
              <TableState
                columns={5}
                isLoading={logs.isPending}
                error={logs.error}
                isEmpty={items.length === 0}
                emptyIcon={ScrollText}
                emptyTitle={isFiltered ? t`No requests match these filters` : t`No requests yet`}
                emptyDescription={
                  isFiltered
                    ? t`Try fewer filters or another route.`
                    : t`Call the API with a test key or run your app against Test mode and the calls show up here.`
                }
              />
              {items.map((log) => (
                <TableRow key={log.id}>
                  <Td className="whitespace-nowrap text-muted-foreground text-xs">
                    {formatDateTime(log.at, { dateStyle: "short", timeStyle: "medium" })}
                  </Td>
                  <Td className="max-w-80">
                    <button
                      type="button"
                      onClick={() => setSelected(log)}
                      className="max-w-full cursor-pointer break-all rounded-sm text-left font-mono text-xs underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                      translate="no"
                    >
                      <span className="font-semibold">{log.method}</span> {log.path}
                    </button>
                  </Td>
                  <Td>
                    <StatusBadge status={log.status} code={log.code} />
                  </Td>
                  <Td className="text-xs">{i18n._(CREDENTIAL_LABELS[log.credentialKind])}</Td>
                  <Td align="end" className="whitespace-nowrap text-xs tabular-nums">
                    {t`${log.durationMs} ms`}
                  </Td>
                </TableRow>
              ))}
            </tbody>
          </Table>
          <LoadMore list={logs} />
        </>
      )}
      <LogDetail summary={selected} onClose={() => setSelected(null)} />
    </>
  );
}
