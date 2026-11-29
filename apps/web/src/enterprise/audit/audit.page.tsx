import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDate, formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileDown, ScrollText, ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { EventsTable } from "../../events/events.table.tsx";
import { api } from "../../infra/api.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { useReauth } from "../../infra/reauth.tsx";
import {
  AUDIT_KEY,
  type AuditExport,
  type AuditFilters,
  type AuditFormat,
  type AuditSettings,
  auditExportsPoll,
  auditExportsQuery,
  auditParams,
  auditSearchQuery,
  auditSettingsQuery,
  type ChainVerification,
  downloadAuditExport,
  NO_AUDIT_FILTERS,
} from "./audit.queries.ts";

export const route = "/organization/audit";

export const permission: Permission = "audit:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Advanced audit`,
  icon: ShieldCheck,
  capability: "audit.advanced",
};

type Tab = "search" | "exports" | "integrity";

const STATUS_TONES = { pending: "neutral", ready: "success", failed: "destructive", expired: "neutral" } as const;

function Search({ onExport }: { onExport: (filters: AuditFilters) => void }) {
  const { t } = useLingui();
  const [filters, setFilters] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  const ids = { actor: useId(), action: useId(), q: useId(), data: useId(), from: useId(), to: useId() };
  const settled = useDebouncedValue(filters);
  const search = useInfiniteQuery(auditSearchQuery(settled, true));
  const items = itemsOf(search.data);
  const set = <K extends keyof AuditFilters>(key: K, value: AuditFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }));
  return (
    <>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t`Action starts with`} htmlFor={ids.action}>
          <Input
            id={ids.action}
            autoComplete="off"
            spellCheck={false}
            placeholder="license."
            value={filters.action}
            onChange={(e) => set("action", e.target.value)}
          />
        </Field>
        <Field label={t`Actor id`} htmlFor={ids.actor}>
          <Input
            id={ids.actor}
            autoComplete="off"
            spellCheck={false}
            value={filters.actorId}
            onChange={(e) => set("actorId", e.target.value)}
          />
        </Field>
        <Field label={t`Text in the data`} htmlFor={ids.q}>
          <Input id={ids.q} autoComplete="off" value={filters.q} onChange={(e) => set("q", e.target.value)} />
        </Field>
        <Field label={t`Data contains (JSON)`} htmlFor={ids.data}>
          <Input
            id={ids.data}
            autoComplete="off"
            spellCheck={false}
            placeholder='{"plan":"pro"}'
            value={filters.data}
            onChange={(e) => set("data", e.target.value)}
          />
        </Field>
        <Field label={t`Mode`} htmlFor="audit-mode">
          <Select id="audit-mode" value={filters.mode} onChange={(e) => set("mode", e.target.value)}>
            <option value="">{t`Any mode`}</option>
            <option value="live">{t`Live`}</option>
            <option value="test">{t`Test`}</option>
          </Select>
        </Field>
        <Field label={t`From`} htmlFor={ids.from}>
          <Input id={ids.from} type="date" value={filters.from} onChange={(e) => set("from", e.target.value)} />
        </Field>
        <Field label={t`To`} htmlFor={ids.to}>
          <Input id={ids.to} type="date" value={filters.to} onChange={(e) => set("to", e.target.value)} />
        </Field>
        <div className="flex items-end gap-2">
          <Button variant="secondary" onClick={() => onExport(filters)}>
            <FileDown aria-hidden className="size-4" />
            <Trans>Export these events</Trans>
          </Button>
        </div>
      </div>
      <EventsTable
        items={items}
        isLoading={search.isPending}
        error={search.error}
        emptyTitle={t`No events match`}
        emptyDescription={t`Change the filters or the dates to search again.`}
      />
      <LoadMore list={search} />
    </>
  );
}

function ExportRow({ item }: { item: AuditExport }) {
  const { t } = useLingui();
  const download = useMutation({ mutationFn: () => downloadAuditExport(item) });
  const statusLabel = {
    pending: t`Preparing`,
    ready: t`Ready`,
    failed: t`Too many events`,
    expired: t`Expired`,
  }[item.status];
  return (
    <TableRow>
      <Td className="whitespace-nowrap">{formatDateTime(item.createdAt)}</Td>
      <Td>
        <code translate="no" className="font-mono text-xs uppercase">
          {item.format}
        </code>
      </Td>
      <Td>
        <Badge tone={STATUS_TONES[item.status]} hasGlyph>
          {statusLabel}
        </Badge>
        {item.status === "failed" && (
          <span className="mt-1 block max-w-56 text-muted-foreground text-xs">
            <Trans>Narrow the filters and ask again.</Trans>
          </span>
        )}
      </Td>
      <Td className="max-w-48 text-muted-foreground text-xs">
        {item.sha256 ? (
          <code translate="no" className="break-all font-mono">
            {item.sha256}
          </code>
        ) : (
          "-"
        )}
      </Td>
      <Td className="whitespace-nowrap text-muted-foreground text-xs">
        {item.status === "ready" ? formatDateTime(item.expiresAt) : "-"}
      </Td>
      <Td align="end">
        {item.status === "ready" && (
          <>
            <Button variant="secondary" isLoading={download.isPending} onClick={() => download.mutate()}>
              <Download aria-hidden className="size-4" />
              <Trans>Download</Trans>
            </Button>
            <FormError error={download.error} />
          </>
        )}
      </Td>
    </TableRow>
  );
}

function Exports({
  pending,
  isLocked,
  onClear,
}: {
  pending: AuditFilters | null;
  isLocked: boolean;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [format, setFormat] = useState<AuditFormat>("jsonl");
  const formatId = useId();
  const list = useInfiniteQuery({ ...auditExportsQuery, refetchInterval: auditExportsPoll });
  const items = itemsOf(list.data);
  const create = useMutation({
    mutationFn: () => {
      const params = auditParams(pending ?? ({ ...NO_AUDIT_FILTERS } as AuditFilters));
      const filters = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== ""));
      return withReauth(() => api("POST", "/v1/audit/exports", { format, filters }));
    },
    onSuccess: async () => {
      onClear();
      await queryClient.invalidateQueries({ queryKey: [...AUDIT_KEY, "exports"] });
    },
  });
  return (
    <>
      {!isLocked && (
        <form
          className="mb-4 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <Field label={t`Format`} htmlFor={formatId} error={fieldMessageOf(create.error, "format")}>
            <Select id={formatId} value={format} onChange={(e) => setFormat(e.target.value as AuditFormat)}>
              <option value="jsonl">JSON Lines</option>
              <option value="csv">CSV</option>
            </Select>
          </Field>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Request an export</Trans>
          </Button>
          <p className="basis-full text-muted-foreground text-xs">
            {pending ? (
              <Trans>
                The export uses the filters of the search you just made. Marquekey asks you to confirm it is you.
              </Trans>
            ) : (
              <Trans>
                Without filters the export has every event you can see. Marquekey asks you to confirm it is you.
              </Trans>
            )}
          </p>
          <FormError error={create.error} />
        </form>
      )}
      <Table label={t`Audit exports`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Requested</Trans>
            </Th>
            <Th>
              <Trans>Format</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>SHA-256</Trans>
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
            emptyIcon={FileDown}
            emptyTitle={t`No exports yet`}
            emptyDescription={t`Exports are encrypted at rest and stay available for a few hours. They carry the chain hashes so you can keep them outside Marquekey.`}
          />
          {items.map((item) => (
            <ExportRow key={item.id} item={item} />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
    </>
  );
}

function Integrity({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(auditSettingsQuery);
  const [draft, setDraft] = useState<{ retentionDays: string; hashChainEnabled: boolean } | null>(null);
  const ids = { retention: useId() };
  const withReauth = useReauth();
  const [isConfirming, setIsConfirming] = useState(false);
  const data: AuditSettings | undefined = settings.data;
  const form =
    draft ?? (data ? { retentionDays: String(data.retentionDays), hashChainEnabled: data.hashChainEnabled } : null);
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api<AuditSettings>("PATCH", "/v1/audit/settings", {
          retentionDays: Number(form?.retentionDays),
          hashChainEnabled: form?.hashChainEnabled,
        }),
      ),
    onSuccess: async () => {
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: [...AUDIT_KEY, "settings"] });
    },
  });
  const verify = useMutation({ mutationFn: () => api<ChainVerification>("GET", "/v1/audit/chain/verify") });
  if (!data || !form) {
    return <LoadingOrError error={settings.error} />;
  }
  const result = verify.data;
  const isLowering = Number(form.retentionDays) < data.retentionDays;
  const isTurningOff = data.hashChainEnabled && !form.hashChainEnabled;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Save these audit changes?`}
        description={
          <>
            {isLowering && (
              <span className="block">
                <Trans>
                  Events older than {form.retentionDays} days are deleted when the retention runs and cannot be
                  recovered.
                </Trans>
              </span>
            )}
            {isTurningOff && (
              <span className="block">
                <Trans>With the chain off, new days are no longer hashed and changes to them cannot be proved.</Trans>
              </span>
            )}
          </>
        }
        confirmLabel={t`Confirm and save`}
        onConfirm={() => save.mutate()}
      />
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (isLowering || isTurningOff) {
            setIsConfirming(true);
          } else {
            save.mutate();
          }
        }}
      >
        <fieldset disabled={isLocked} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <Field
            label={t`Keep events for (days)`}
            htmlFor={ids.retention}
            error={fieldMessageOf(save.error, "retentionDays")}
            hint={t`Community keeps ${data.communityRetentionDays} days. Advanced audit goes up to ${data.maxRetentionDays}.`}
          >
            <Input
              id={ids.retention}
              type="number"
              inputMode="numeric"
              min={1}
              max={data.maxRetentionDays}
              value={form.retentionDays}
              onChange={(e) => setDraft({ ...form, retentionDays: e.target.value })}
            />
          </Field>
          <Checkbox
            label={t`Chain the events of every day with a hash`}
            checked={form.hashChainEnabled}
            onChange={(e) => setDraft({ ...form, hashChainEnabled: e.target.checked })}
          />
          <p className="text-muted-foreground text-xs">
            <Trans>
              The chain is evidence that the database was changed, not a way to prevent it. A day closes two days later
              and the export carries the hashes so you can keep them somewhere else.
            </Trans>
          </p>
        </fieldset>
        {!isLocked && (
          <div>
            <Button type="submit" isLoading={save.isPending}>
              <Trans>Save</Trans>
            </Button>
          </div>
        )}
        <FormError error={save.error} />
      </form>
      <section aria-labelledby="audit-chain" className="flex flex-col gap-3">
        <h2 id="audit-chain" className="font-semibold text-base">
          <Trans>Chain of hashes</Trans>
        </h2>
        <p className="text-muted-foreground text-sm">
          {data.chainLastDay ? (
            <Trans>
              {data.chainDays} days chained, up to {formatDate(data.chainLastDay)}.
            </Trans>
          ) : (
            <Trans>No day is chained yet.</Trans>
          )}
        </p>
        {!isLocked && (
          <div>
            <Button
              variant="secondary"
              isLoading={verify.isPending}
              disabled={data.chainDays === 0}
              onClick={() => verify.mutate()}
            >
              <ShieldCheck aria-hidden className="size-4" />
              <Trans>Verify the chain</Trans>
            </Button>
          </div>
        )}
        <FormError error={verify.error} />
        {result?.ok && (
          <Notice tone="success">
            <Trans>
              The chain matches the events: {result.daysChecked} days checked, {result.daysUnverifiable} older than the
              retention.
            </Trans>
          </Notice>
        )}
        {result && !result.ok && (
          <Notice tone="warning">
            <Trans>
              The chain breaks on {formatDate(result.brokenDay ?? "")}. An event of that day changed or a link is
              missing.
            </Trans>
          </Notice>
        )}
      </section>
    </div>
  );
}

function Audit({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const [chosenTab, setTab] = useState<Tab>("search");
  const tab = isLocked && chosenTab === "search" ? "exports" : chosenTab;
  const tabs: { value: Tab; label: string }[] = [
    { value: "search", label: t`Search` },
    { value: "exports", label: t`Exports` },
    { value: "integrity", label: t`Retention and chain` },
  ];
  const [forExport, setForExport] = useState<AuditFilters | null>(null);
  return (
    <>
      <PageHeader
        icon={ScrollText}
        title={t`Advanced audit`}
        description={t`Search every event with long retention, export it encrypted and prove with a chain of hashes that it was not changed.`}
      />
      <Tabs
        label={t`Advanced audit sections`}
        idBase="audit"
        value={tab}
        onChange={setTab}
        tabs={isLocked ? tabs.filter((item) => item.value !== "search") : tabs}
      />
      <TabPanel idBase="audit" value={tab} className="mt-4">
        {tab === "search" && (
          <Search
            onExport={(filters) => {
              setForExport(filters);
              setTab("exports");
            }}
          />
        )}
        {tab === "exports" && <Exports pending={forExport} isLocked={isLocked} onClear={() => setForExport(null)} />}
        {tab === "integrity" && <Integrity isLocked={isLocked} />}
      </TabPanel>
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <>
      <title>{t`Advanced audit`}</title>
      <EnterpriseGate capability="audit.advanced" feature={t`Advanced audit`} keepWhenLocked>
        {(isLocked) => <Audit isLocked={isLocked} />}
      </EnterpriseGate>
    </>
  );
}
