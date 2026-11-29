import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, CalendarClock, Download, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { ReportChart } from "./reports.charts.tsx";
import {
  type CohortGroup,
  deleteSchedule,
  downloadRun,
  fetchRunTable,
  REPORT_KINDS,
  REPORTS_KEY,
  type ReportKind,
  type ReportRun,
  reportRunsPoll,
  requestRun,
  runsQuery,
  schedulesQuery,
} from "./reports.queries.ts";

export const route = "/reports/advanced";

export const permission: Permission = "reports:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Advanced reports`,
  icon: BarChart3,
  capability: "reports.advanced",
};

const STATUS_TONES = { pending: "neutral", running: "neutral", ready: "success", failed: "destructive" } as const;

function ModeBadge({ mode }: { mode: string }) {
  const { t } = useLingui();
  if (isEnvironmentMode(mode)) {
    return (
      <Badge tone="outline">
        <span translate="no">{mode}</span>
      </Badge>
    );
  }
  return mode === "live" ? <Badge tone="warning">{t`Live`}</Badge> : <Badge tone="neutral">{t`Test`}</Badge>;
}

function Viewer({ run }: { run: ReportRun }) {
  const { t } = useLingui();
  const table = useQuery({
    queryKey: [...REPORTS_KEY, "file", run.id],
    queryFn: () => fetchRunTable(run.id),
    enabled: run.status === "ready",
  });
  const data = table.data;
  return (
    <section aria-label={t`Report result`} className="mt-6 flex flex-col gap-4 rounded-md border border-border p-4">
      <FormError error={table.error} />
      {data && <ReportChart kind={run.kind} table={data} />}
      {data && data.rows.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">
            <Trans>Show the table</Trans>
          </summary>
          <div className="mt-2 overflow-x-auto">
            <Table label={t`Report rows`}>
              <TableHead>
                <tr>
                  {data.header.map((name) => (
                    <Th key={name}>{name}</Th>
                  ))}
                </tr>
              </TableHead>
              <tbody>
                {data.rows.map((row) => (
                  <TableRow key={Object.values(row).join("|")}>
                    {data.header.map((name) => (
                      <Td key={name} className="tabular-nums">
                        {row[name]}
                      </Td>
                    ))}
                  </TableRow>
                ))}
              </tbody>
            </Table>
          </div>
        </details>
      )}
    </section>
  );
}

function RunRow({ run, onView }: { run: ReportRun; onView: () => void }) {
  const { t } = useLingui();
  const download = useMutation({ mutationFn: () => downloadRun(run) });
  const labels = { pending: t`Preparing`, running: t`Preparing`, ready: t`Ready`, failed: t`Failed` };
  return (
    <TableRow>
      <Td className="whitespace-nowrap">{formatDateTime(run.createdAt)}</Td>
      <Td>
        <ModeBadge mode={run.mode} />
      </Td>
      <Td className="tabular-nums">{run.months}</Td>
      <Td>
        <Badge tone={STATUS_TONES[run.status]} hasGlyph>
          {labels[run.status]}
        </Badge>
        {run.scheduleId && <span className="ml-2 text-muted-foreground text-xs">{t`Scheduled`}</span>}
      </Td>
      <Td className="whitespace-nowrap text-muted-foreground text-xs">
        {run.expiresAt ? formatDateTime(run.expiresAt) : "-"}
      </Td>
      <Td align="end">
        {run.status === "ready" && (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onView}>
              <Trans>View</Trans>
            </Button>
            <Button variant="secondary" isLoading={download.isPending} onClick={() => download.mutate()}>
              <Download aria-hidden className="size-4" />
              <Trans>CSV</Trans>
            </Button>
          </div>
        )}
        <FormError error={download.error} />
      </Td>
    </TableRow>
  );
}

function Schedules({ kind }: { kind: ReportKind }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const list = useInfiniteQuery(schedulesQuery(kind));
  const items = itemsOf(list.data);
  const [deleting, setDeleting] = useState<ReportRun | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => deleteSchedule(id),
    onSuccess: async () => {
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: [...REPORTS_KEY, "schedules"] });
    },
  });
  return (
    <section aria-labelledby="report-schedules" className="mt-8">
      <h2 id="report-schedules" className="mb-2 font-semibold text-base">
        <Trans>Schedules</Trans>
      </h2>
      <Table label={t`Report schedules`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Cron (UTC)</Trans>
            </Th>
            <Th>
              <Trans>Mode</Trans>
            </Th>
            <Th>
              <Trans>Months</Trans>
            </Th>
            <Th>
              <Trans>Recipients</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={5}
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={CalendarClock}
            emptyTitle={t`No schedules`}
            emptyDescription={t`A schedule builds the report on its own and emails the people you choose.`}
          />
          {items.map((item) => (
            <TableRow key={item.id}>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {item.schedule}
                </code>
              </Td>
              <Td>
                <ModeBadge mode={item.mode} />
              </Td>
              <Td className="tabular-nums">{item.months}</Td>
              <Td className="text-muted-foreground text-xs">{item.recipients.join(", ") || "-"}</Td>
              <Td align="end">
                <Button
                  variant="secondary"
                  isLoading={remove.isPending && remove.variables === item.id}
                  onClick={() => setDeleting(item)}
                >
                  <Trash2 aria-hidden className="size-4" />
                  <Trans>Delete</Trans>
                </Button>
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => {
          setDeleting(null);
          remove.reset();
        }}
        title={t`Delete this schedule?`}
        description={t`The report stops running on its own. The files it already built stay available until they expire.`}
        confirmLabel={t`Delete schedule`}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
        isPending={remove.isPending}
        error={remove.error}
      />
    </section>
  );
}

function KindSelect({ id, value, onChange }: { id: string; value: ReportKind; onChange: (kind: ReportKind) => void }) {
  const { t } = useLingui();
  const labels: Record<ReportKind, string> = {
    cohorts: t`Cohorts`,
    trial_funnel: t`Trial funnel`,
    churn: t`Churn`,
    mrr_movements: t`MRR movements`,
  };
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value as ReportKind)}>
      {REPORT_KINDS.map((kind) => (
        <option key={kind} value={kind}>
          {labels[kind]}
        </option>
      ))}
    </Select>
  );
}

function Reports({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [kind, setKind] = useState<ReportKind>("cohorts");
  const [months, setMonths] = useState("12");
  const [groupBy, setGroupBy] = useState<CohortGroup>("none");
  const [schedule, setSchedule] = useState("");
  const [recipients, setRecipients] = useState("");
  const [viewing, setViewing] = useState<ReportRun | null>(null);
  const ids = { kind: useId(), months: useId(), group: useId(), cron: useId(), mail: useId() };
  const list = useInfiniteQuery({ ...runsQuery(kind), refetchInterval: reportRunsPoll });
  const items = itemsOf(list.data);
  const create = useMutation({
    mutationFn: () =>
      withReauth(() =>
        requestRun(kind, {
          months: Number(months),
          ...(kind === "cohorts" ? { groupBy } : {}),
          ...(schedule.trim()
            ? {
                schedule: schedule.trim(),
                recipients: recipients
                  .split(/[\s,;]+/)
                  .map((email) => email.trim())
                  .filter(Boolean),
              }
            : {}),
        }),
      ),
    onSuccess: async () => {
      setSchedule("");
      setRecipients("");
      await queryClient.invalidateQueries({ queryKey: [...REPORTS_KEY] });
    },
  });
  const chooseKind = (value: ReportKind) => {
    setKind(value);
    setViewing(null);
  };
  return (
    <>
      <PageHeader
        icon={BarChart3}
        title={t`Advanced reports`}
        description={t`Cohorts, trial conversion, churn and MRR movements built in the background and kept as encrypted CSV files.`}
      />
      {isLocked ? (
        <div className="mb-6 max-w-xs">
          <Field label={t`Report`} htmlFor={ids.kind}>
            <KindSelect id={ids.kind} value={kind} onChange={chooseKind} />
          </Field>
        </div>
      ) : (
        <form
          className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <Field label={t`Report`} htmlFor={ids.kind}>
            <KindSelect id={ids.kind} value={kind} onChange={chooseKind} />
          </Field>
          <Field label={t`Months back`} htmlFor={ids.months} error={fieldMessageOf(create.error, "months")}>
            <Input
              id={ids.months}
              type="number"
              inputMode="numeric"
              min={1}
              value={months}
              onChange={(e) => setMonths(e.target.value)}
            />
          </Field>
          {kind === "cohorts" && (
            <Field label={t`Group by`} htmlFor={ids.group} error={fieldMessageOf(create.error, "groupBy")}>
              <Select id={ids.group} value={groupBy} onChange={(e) => setGroupBy(e.target.value as CohortGroup)}>
                <option value="none">{t`Nothing`}</option>
                <option value="plan">{t`Plan`}</option>
                <option value="channel">{t`Channel`}</option>
                <option value="reseller">{t`Reseller`}</option>
              </Select>
            </Field>
          )}
          <Field
            label={t`Repeat (cron, UTC)`}
            htmlFor={ids.cron}
            error={fieldMessageOf(create.error, "schedule")}
            hint={t`Leave empty to run it once.`}
          >
            <Input
              id={ids.cron}
              autoComplete="off"
              spellCheck={false}
              placeholder="0 9 * * 1"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
            />
          </Field>
          {schedule.trim() !== "" && (
            <Field
              label={t`Email to`}
              htmlFor={ids.mail}
              error={fieldMessageOf(create.error, "recipients")}
              hint={t`Users of this organization, separated by commas.`}
            >
              <Input
                id={ids.mail}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={recipients}
                onChange={(e) => setRecipients(e.target.value)}
              />
            </Field>
          )}
          <div className="flex items-end">
            <Button type="submit" isLoading={create.isPending}>
              {schedule.trim() ? <Trans>Save schedule</Trans> : <Trans>Run report</Trans>}
            </Button>
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <FormError error={create.error} />
          </div>
        </form>
      )}
      <Table label={t`Report runs`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Requested</Trans>
            </Th>
            <Th>
              <Trans>Mode</Trans>
            </Th>
            <Th>
              <Trans>Months</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Available until</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={6}
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={BarChart3}
            emptyTitle={t`No reports yet`}
            emptyDescription={t`Run a report. It is ready in a minute and stays available for a few days.`}
          />
          {items.map((item) => (
            <RunRow key={item.id} run={item} onView={() => setViewing(item)} />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      {viewing && viewing.kind === kind && <Viewer run={viewing} />}
      <Schedules kind={kind} />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <>
      <title>{t`Advanced reports`}</title>
      <EnterpriseGate capability="reports.advanced" feature={t`Advanced reports`} keepWhenLocked>
        {(isLocked) => <Reports isLocked={isLocked} />}
      </EnterpriseGate>
    </>
  );
}
