import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { CopyTextButton } from "@marquekey/ui/copy-button.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Circle, CircleArrowUp, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { PriorityTag } from "./updates.priority.tsx";
import {
  type InstanceUpdate,
  type InstanceUpdates,
  isUpdateOpen,
  type PanelReason,
  UPDATES_KEY,
  type UpdateFailureCode,
  type UpdateStep,
  updateHistoryQuery,
  updatesQuery,
} from "./updates.queries.ts";

export const route = "/organization/updates";

export const nav: NavEntry = {
  section: "organization",
  label: msg`Updates`,
  icon: CircleArrowUp,
  isOperatorOnly: true,
};

const HA_GUIDE = "https://docs.marquekey.com/self-hosting/high-availability#updates";
const BACKUP_GUIDE = "https://docs.marquekey.com/self-hosting/backups#restore";
const READY_PATH = "/readyz";

const STEPS: { step: UpdateStep; label: MessageDescriptor }[] = [
  { step: "pulling", label: msg`Downloading` },
  { step: "backing_up", label: msg`Backing up the database` },
  { step: "migrating", label: msg`Updating the database` },
];

const STATUS_LABELS = {
  pending: msg`Waiting`,
  running: msg`Running`,
  succeeded: msg`Updated`,
  rolled_back: msg`Rolled back`,
  failed: msg`Failed`,
} as const;

const STATUS_TONES = {
  pending: "warning",
  running: "warning",
  succeeded: "success",
  rolled_back: "destructive",
  failed: "destructive",
} as const;

const SOURCE_LABELS = {
  panel: msg`Dashboard`,
  console: msg`Console`,
  rollback: msg`Rollback`,
} as const;

const FAILURE_LABELS: Record<UpdateFailureCode, MessageDescriptor> = {
  request_write_failed: msg`The server could not leave the request for the host`,
  request_invalid: msg`The host refused the request as not valid`,
  version_unavailable: msg`The installer of this version is not published`,
  installer_unsigned: msg`The installer is not signed by the release of its version`,
  version_not_newer: msg`The version is not newer than the installed one`,
  below_minimum_version: msg`The installed version is below the minimum of this release`,
  postgres_major_changed: msg`This version needs another major version of Postgres`,
  panel_not_allowed: msg`This server updates from its console`,
  not_enough_space: msg`There was not enough free space for the dump`,
  pull_failed: msg`The images of the new version could not be downloaded`,
  image_unsigned: msg`The image of the new version is not signed`,
  backup_failed: msg`The dump of the database failed; nothing changed`,
  migration_failed: msg`The new version did not start`,
  rollback_failed: msg`The previous version could not start`,
  interrupted: msg`The update was interrupted before it changed anything`,
  superseded: msg`An update from the console took its place`,
  host_unreachable: msg`Nobody picked up the update on the server`,
};

const WARNING_LABELS = {
  offsite_backup_failed: msg`The encrypted backup before the update failed; the local dump was kept`,
  post_steps_failed: msg`Some steps after the start failed; see the message`,
} as const;

function isUnreachable(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status === 502 || error.status === 503);
}

function Command({ value }: { value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <code
        translate="no"
        className="max-w-full overflow-x-auto whitespace-pre rounded-md border bg-muted px-2 py-1 font-mono text-xs"
      >
        {value}
      </code>
      <CopyTextButton size="sm" value={value} />
    </div>
  );
}

function ReasonNotice({ reason, updates }: { reason: PanelReason; updates: InstanceUpdates }) {
  const minimum = updates.available?.minimumVersion ?? "";
  switch (reason) {
    case "cloud":
      return null;
    case "not_configured":
      return (
        <Notice tone="info">
          <Trans>Updates aren't configured for this installation</Trans>
        </Notice>
      );
    case "disabled":
      return (
        <Notice tone="info">
          <Trans>
            Update checks are turned off.{" "}
            <Link to="/organization/instance" className="font-medium underline underline-offset-2">
              Open the settings of the instance
            </Link>
          </Trans>
        </Notice>
      );
    case "ha":
      return (
        <Notice tone="info">
          <Trans>
            Follow the update procedure for HA.{" "}
            <a href={HA_GUIDE} className="font-medium underline underline-offset-2">
              Open the guide
            </a>
          </Trans>
        </Notice>
      );
    case "postgres_major_changed":
      return (
        <Notice tone="warning">
          <Trans>
            This version needs a new major version of Postgres.{" "}
            <a href={BACKUP_GUIDE} className="font-medium underline underline-offset-2">
              Open the guide to back up and restore
            </a>
          </Trans>
        </Notice>
      );
    case "below_minimum_version":
      return (
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <Trans>Update to {minimum} first</Trans>
          </p>
          {updates.minimumUpdateCommand && <Command value={updates.minimumUpdateCommand} />}
        </div>
      );
    default:
      return (
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <Trans>Update from the server's console</Trans>
          </p>
          {updates.updateCommand && <Command value={updates.updateCommand} />}
        </div>
      );
  }
}

function stepState(current: InstanceUpdate, step: UpdateStep) {
  const order: (UpdateStep | null)[] = [null, "pulling", "backing_up", "migrating", "started"];
  const reached = current.step === "rolling_back" ? order.indexOf("migrating") : order.indexOf(current.step);
  const index = order.indexOf(step);
  if (index < reached || current.step === "started") {
    return "done";
  }
  return index === reached ? "active" : "waiting";
}

export function UpdateProgress({ current }: { current: InstanceUpdate }) {
  const { i18n } = useLingui();
  if (current.status === "pending") {
    return (
      <p role="status" className="flex items-center gap-2 text-sm">
        <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
        <Trans>Waiting for the server to pick up the update…</Trans>
      </p>
    );
  }
  const steps =
    current.step === "rolling_back" ? [...STEPS, { step: "rolling_back" as const, label: msg`Rolling back` }] : STEPS;
  return (
    <ol aria-label={i18n._(msg`Steps of the update`)} className="flex flex-col gap-2 text-sm">
      {steps.map(({ step, label }) => {
        const state = step === "rolling_back" ? "active" : stepState(current, step);
        return (
          <li
            key={step}
            aria-current={state === "active" ? "step" : undefined}
            className={cn("flex items-center gap-2", state === "waiting" && "text-muted-foreground")}
          >
            {state === "done" && <Check aria-hidden="true" className="size-4 text-success" />}
            {state === "active" && (
              <Loader2 aria-hidden="true" className="size-4 animate-spin text-warning motion-reduce:animate-none" />
            )}
            {state === "waiting" && <Circle aria-hidden="true" className="size-4" />}
            {i18n._(label)}
          </li>
        );
      })}
    </ol>
  );
}

function CurrentUpdate({ updates }: { updates: InstanceUpdates }) {
  const current = updates.current;
  if (!current) {
    return null;
  }
  if (current.stuck) {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <Notice tone="warning">
          <Trans>The update stopped responding. Run this on the server:</Trans>
        </Notice>
        <Command value={updates.resumeCommand} />
      </div>
    );
  }
  if (current.status === "failed" && current.failureCode === "rollback_failed") {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <Notice tone="warning">
          <Trans>The update failed and the previous version couldn't start. Run this on the server:</Trans>
        </Notice>
        <Command value={updates.resumeCommand} />
      </div>
    );
  }
  if (isUpdateOpen(updates)) {
    return <UpdateProgress current={current} />;
  }
  return null;
}

function useRestartWatch(updates: InstanceUpdates | undefined, isRestarting: boolean) {
  const queryClient = useQueryClient();
  const installed = useRef<string | null>(null);
  useEffect(() => {
    if (updates?.version && installed.current === null) {
      installed.current = updates.version;
    }
  }, [updates?.version]);
  const pollMs = updates ? updates.pollSeconds * 1000 : null;
  useEffect(() => {
    if (!isRestarting || pollMs === null) {
      return;
    }
    const abort = new AbortController();
    let isChecking = false;
    const timer = window.setInterval(async () => {
      if (isChecking) {
        return;
      }
      isChecking = true;
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(pollMs)]);
      const ready = await fetch(READY_PATH, { cache: "no-store", signal }).catch(() => null);
      const latest = ready?.ok ? await queryClient.fetchQuery(updatesQuery).catch(() => null) : null;
      isChecking = false;
      if (latest && installed.current !== null && latest.version !== installed.current) {
        window.location.reload();
      }
    }, pollMs);
    return () => {
      window.clearInterval(timer);
      abort.abort();
    };
  }, [isRestarting, pollMs, queryClient]);
}

export function UpdateSection() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [isWaiting, setIsWaiting] = useState(false);
  const updates = useQuery({
    ...updatesQuery,
    retry: false,
    refetchInterval: (query) =>
      query.state.data && (isUpdateOpen(query.state.data) || isWaiting) ? query.state.data.pollSeconds * 1000 : false,
  });
  const start = useMutation({
    mutationFn: () => withReauth(() => api<InstanceUpdate>("POST", "/v1/updates")),
    onSuccess: async () => {
      setIsWaiting(true);
      await queryClient.invalidateQueries({ queryKey: UPDATES_KEY });
    },
  });
  const data = updates.data;
  const isRestarting = isUnreachable(updates.error) && (isUpdateOpen(data) || isWaiting);
  useRestartWatch(data, isRestarting);
  if (isRestarting) {
    return (
      <FormSection title={t`Version`}>
        <p role="status" className="flex items-center gap-2 text-sm">
          <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          <Trans>Marquekey is restarting. This page continues when it's back.</Trans>
        </p>
      </FormSection>
    );
  }
  if (!data) {
    return (
      <FormSection title={t`Version`}>
        <FormError error={updates.error} />
      </FormSection>
    );
  }
  if (data.panel.reason === "cloud") {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>The cloud operator deploys new versions with its own pipeline.</Trans>
      </p>
    );
  }
  const available = data.available;
  const needsResume =
    data.current?.stuck === true ||
    (data.current?.status === "failed" && data.current.failureCode === "rollback_failed");
  const canUpdate = data.panel.available && !isUpdateOpen(data) && !needsResume;
  return (
    <FormSection
      title={t`Version`}
      description={t`An update verifies the signature of the new version, dumps the database and goes back to the previous version if it does not start.`}
    >
      <p className="text-sm">
        <Trans>
          This server runs Marquekey <span className="font-medium tabular-nums">{data.version}</span>.
        </Trans>
      </p>
      {available && (
        <div className="flex flex-col gap-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-balance font-medium text-base">
              <Trans>
                Version{" "}
                <span translate="no" className="tabular-nums">
                  {available.version}
                </span>{" "}
                is available
              </Trans>
            </h3>
            <PriorityTag priority={available.priority} />
            <span className="text-muted-foreground text-xs">{formatDate(available.releasedAt)}</span>
          </div>
          {available.notes && <p className="max-w-prose whitespace-pre-line break-words text-sm">{available.notes}</p>}
          <div>
            <Button disabled={!canUpdate} isLoading={start.isPending} onClick={() => start.mutate()}>
              <Trans>Update</Trans>
            </Button>
          </div>
          <FormError error={start.error} />
          {data.panel.reason && <ReasonNotice reason={data.panel.reason} updates={data} />}
        </div>
      )}
      {!available && (data.panel.reason === "not_configured" || data.panel.reason === "disabled") && (
        <ReasonNotice reason={data.panel.reason} updates={data} />
      )}
      {!available && data.panel.reason !== "not_configured" && data.panel.reason !== "disabled" && (
        <p className="text-muted-foreground text-sm">
          <Trans>This is the newest version.</Trans>
        </p>
      )}
      <CurrentUpdate updates={data} />
    </FormSection>
  );
}

function HistorySection() {
  const { t, i18n } = useLingui();
  const history = useInfiniteQuery(updateHistoryQuery);
  const items = itemsOf(history.data);
  return (
    <FormSection title={t`History`}>
      <Table>
        <TableHead>
          <Th>{t`Versions`}</Th>
          <Th>{t`Status`}</Th>
          <Th>{t`From`}</Th>
          <Th>{t`Started`}</Th>
        </TableHead>
        <tbody>
          <TableState
            columns={4}
            isLoading={history.isPending}
            error={history.error}
            isEmpty={items.length === 0}
            emptyIcon={CircleArrowUp}
            emptyTitle={t`No updates yet`}
            emptyDescription={t`Each update of this server shows here with its result.`}
          />
          {items.map((update) => (
            <TableRow key={update.id}>
              <Td className="tabular-nums">
                <Trans>
                  {update.fromVersion} to {update.toVersion}
                </Trans>
              </Td>
              <Td>
                <div className="flex min-w-48 flex-col items-start gap-1">
                  <Badge tone={STATUS_TONES[update.status]}>{i18n._(STATUS_LABELS[update.status])}</Badge>
                  {update.failureCode && (
                    <span className="max-w-xs text-xs">{i18n._(FAILURE_LABELS[update.failureCode])}</span>
                  )}
                  {update.failureMessage && (
                    <span translate="no" className="max-w-xs break-words text-muted-foreground text-xs">
                      {update.failureMessage}
                    </span>
                  )}
                  {update.warnings.map((warning) => (
                    <span key={warning} className="max-w-xs text-warning text-xs">
                      {i18n._(WARNING_LABELS[warning])}
                    </span>
                  ))}
                </div>
              </Td>
              <Td>{i18n._(SOURCE_LABELS[update.source])}</Td>
              <Td className="text-sm">{formatTime(update.startedAt ?? update.createdAt)}</Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={history} />
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <title>{t`Updates`}</title>
      <PageHeader
        icon={CircleArrowUp}
        title={t`Updates`}
        description={t`New versions of Marquekey for this server, and the updates it already ran.`}
      />
      <UpdateSection />
      <HistorySection />
    </div>
  );
}
