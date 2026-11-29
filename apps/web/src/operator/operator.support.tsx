import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input, Textarea } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { useInstanceSettings } from "../platform/platform.queries.ts";
import { GrantStateBadge } from "../support-access/support-access.badge.tsx";
import {
  OPERATOR_GRANTS_KEY,
  OPERATOR_VENDORS_KEY,
  operatorGrantsQuery,
  SUPPORT_RESOURCES,
  type SupportResource,
  supportViewQuery,
  type VendorDetail,
} from "./operator.vendors.queries.ts";

export function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function Viewer({ grantId }: { grantId: string }) {
  const { t } = useLingui();
  const [resource, setResource] = useState<SupportResource>("products");
  const labels: Record<SupportResource, string> = {
    products: t`Products`,
    plans: t`Plans`,
    licenses: t`Licenses`,
    activations: t`Activations`,
    events: t`Events`,
    "webhook-deliveries": t`Webhook deliveries`,
  };
  const view = useInfiniteQuery(supportViewQuery(grantId, resource));
  const items = itemsOf(view.data);
  const columns = Object.keys(items[0] ?? {});
  return (
    <div className="flex flex-col gap-3">
      <Tabs
        label={t`Resource`}
        idBase={`support-${grantId}`}
        value={resource}
        onChange={setResource}
        tabs={SUPPORT_RESOURCES.map((value) => ({ value, label: labels[value] }))}
      />
      <TabPanel idBase={`support-${grantId}`} value={resource} className="flex flex-col gap-3">
        <p className="text-muted-foreground text-xs">
          <Trans>Read-only. Every view is recorded in the audit of the vendor and of the instance.</Trans>
        </p>
        <Table label={labels[resource]}>
          <TableHead>
            <tr>
              {columns.map((column) => (
                <Th key={column}>
                  <span translate="no">{column}</span>
                </Th>
              ))}
            </tr>
          </TableHead>
          <tbody>
            <TableState
              columns={Math.max(columns.length, 1)}
              isLoading={view.isPending}
              error={view.error}
              isEmpty={items.length === 0}
              emptyIcon={LifeBuoy}
              emptyTitle={t`Nothing here`}
            />
            {items.map((row) => (
              <TableRow key={String(row.id)}>
                {columns.map((column) => (
                  <Td key={column} className="max-w-48 break-words text-xs" translate="no">
                    {cellText(row[column])}
                  </Td>
                ))}
              </TableRow>
            ))}
          </tbody>
        </Table>
        <LoadMore list={view} />
      </TabPanel>
    </div>
  );
}

export function SupportSection({ vendor }: { vendor: VendorDetail }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const reasonId = useId();
  const hoursId = useId();
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState("4");
  const instanceSettings = useInstanceSettings();
  const maxHours = instanceSettings.data?.settings.find((setting) => setting.name === "support.access.maxHours")?.value;
  const [viewing, setViewing] = useState<string | null>(null);
  const grants = useInfiniteQuery(operatorGrantsQuery);
  const mine = itemsOf(grants.data).filter((grant) => grant.vendorId === vendor.id);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: OPERATOR_GRANTS_KEY }),
      queryClient.invalidateQueries({ queryKey: OPERATOR_VENDORS_KEY }),
    ]);
  const ask = useMutation({
    mutationFn: () =>
      api("POST", `/v1/cloud/operator/vendors/${vendor.id}/support-access`, {
        reason: reason.trim(),
        durationHours: Number(hours),
      }),
    onSuccess: async () => {
      setReason("");
      await refresh();
    },
  });
  const end = useMutation({
    mutationFn: (grantId: string) => api("DELETE", `/v1/cloud/operator/support-access/${grantId}`),
    onSuccess: refresh,
  });
  const isOpen =
    vendor.openSupportAccessId !== null || mine.some((grant) => grant.state === "pending" || grant.state === "active");
  const isOpenElsewhere = isOpen && !mine.some((grant) => grant.state === "pending" || grant.state === "active");
  return (
    <FormSection
      title={t`Support access`}
      description={t`Read-only access to the products, plans, licenses, activations, events and webhook deliveries of the vendor. An owner has to approve it, and the time starts to run when they do.`}
    >
      {isOpenElsewhere && (
        <p role="status" className="text-sm">
          <Trans>This vendor already has an open support access.</Trans>
        </p>
      )}
      {!isOpen && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            ask.mutate();
          }}
        >
          <Field label={t`Reason`} htmlFor={reasonId} hint={t`The owners read this before they approve.`}>
            <Textarea
              id={reasonId}
              required
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <div className="sm:w-48">
            <Field label={t`Duration (hours)`} htmlFor={hoursId}>
              <Input
                id={hoursId}
                type="number"
                inputMode="numeric"
                min={1}
                max={typeof maxHours === "number" ? maxHours : undefined}
                required
                value={hours}
                onChange={(event) => setHours(event.target.value)}
              />
            </Field>
          </div>
          <div>
            <Button type="submit" isLoading={ask.isPending} disabled={reason.trim() === ""}>
              <Trans>Ask for access</Trans>
            </Button>
          </div>
        </form>
      )}
      <FormError error={ask.error ?? end.error} />
      <ul className="flex flex-col gap-3">
        {mine.map((grant) => (
          <li key={grant.id} className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-sm">
                <p className="break-words font-medium">{grant.reason}</p>
                <p className="text-muted-foreground text-xs">
                  <Trans>Asked {formatDateTime(grant.requestedAt)}, </Trans>
                  <Plural value={grant.durationHours} one="# hour" other="# hours" />
                  {grant.state === "active" && (
                    <>
                      {" "}
                      <Trans>until {formatDateTime(grant.expiresAt)}</Trans>
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <GrantStateBadge state={grant.state} pendingLabel={t`Waiting for an owner`} />
                {grant.state === "active" && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-expanded={viewing === grant.id}
                    aria-controls={`support-view-${grant.id}`}
                    onClick={() => setViewing(viewing === grant.id ? null : grant.id)}
                  >
                    {viewing === grant.id ? <Trans>Hide data</Trans> : <Trans>Read data</Trans>}
                  </Button>
                )}
                {(grant.state === "pending" || grant.state === "active") && (
                  <ConfirmButton
                    variant="ghost"
                    size="sm"
                    title={t`End this support access?`}
                    confirmLabel={t`End access`}
                    onConfirm={() => end.mutate(grant.id)}
                  >
                    <Trans>End</Trans>
                  </ConfirmButton>
                )}
              </div>
            </div>
            <div id={`support-view-${grant.id}`}>
              {viewing === grant.id && grant.state === "active" && <Viewer grantId={grant.id} />}
            </div>
          </li>
        ))}
      </ul>
      <LoadMore list={grants} />
    </FormSection>
  );
}
