import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Textarea } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatDateTime, formatNumber } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Sheet } from "@marquekey/ui/sheet.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { useReauth } from "../infra/reauth.tsx";
import {
  KEY_STATUS_LABELS,
  labelOf,
  memberRoleLabel,
  SUBSCRIPTION_STATUS_LABELS,
  VENDOR_STATUS_LABELS,
} from "./operator.labels.ts";
import { cellText, SupportSection } from "./operator.support.tsx";
import {
  OPERATOR_VENDORS_KEY,
  operatorPlansQuery,
  type VendorDetail,
  vendorEventsQuery,
  vendorQuery,
} from "./operator.vendors.queries.ts";

const UNPAID_SUBSCRIPTION_STATUSES = ["canceled", "incomplete_expired"];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function SummarySection({ vendor }: { vendor: VendorDetail }) {
  const { t, i18n } = useLingui();
  const { usage } = vendor;
  const subscription = vendor.subscription;
  return (
    <FormSection title={t`Summary`}>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        <Row label={t`State`}>{i18n._(labelOf(VENDOR_STATUS_LABELS, vendor.status))}</Row>
        <Row label={t`Plan`}>
          <span translate="no">{vendor.plan?.name ?? "-"}</span>
          {vendor.assignedBy && <span className="text-muted-foreground"> ({vendor.assignedBy})</span>}
        </Row>
        <Row label={t`Usage`}>
          <Trans>
            {formatNumber(usage.activeLicenses)} active licenses, {formatNumber(usage.products)} products,{" "}
            {formatNumber(usage.users)} users, {formatNumber(usage.domains)} domains
          </Trans>
        </Row>
        <Row label={t`Subscription`}>
          {subscription ? (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{i18n._(labelOf(SUBSCRIPTION_STATUS_LABELS, subscription.status))}</span>
              {subscription.currentPeriodEnd && (
                <span className="text-muted-foreground">
                  {subscription.cancelAtPeriodEnd ? (
                    <Trans>Ends on {formatDate(subscription.currentPeriodEnd)}</Trans>
                  ) : (
                    <Trans>Renews on {formatDate(subscription.currentPeriodEnd)}</Trans>
                  )}
                </span>
              )}
              <a
                className="underline underline-offset-2"
                href={subscription.customerUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                <Trans>Customer in Stripe</Trans>
              </a>
              {subscription.subscriptionUrl && (
                <a
                  className="underline underline-offset-2"
                  href={subscription.subscriptionUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  <Trans>Subscription in Stripe</Trans>
                </a>
              )}
            </span>
          ) : (
            <Trans>No payments yet</Trans>
          )}
        </Row>
        <Row label={t`Owners`}>
          <span translate="no">{vendor.owners.map((owner) => owner.email).join(", ")}</span>
        </Row>
        <Row label={t`Data keys`}>
          {vendor.keys.length === 0
            ? "-"
            : vendor.keys.map((key) => `v${key.version} ${i18n._(labelOf(KEY_STATUS_LABELS, key.status))}`).join(", ")}
        </Row>
      </dl>
    </FormSection>
  );
}

function PlanSection({ vendor }: { vendor: VendorDetail }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const selectId = useId();
  const plans = useQuery(operatorPlansQuery);
  const [planKey, setPlanKey] = useState(vendor.plan?.planKey ?? "");
  const paysSubscription =
    vendor.subscription !== null &&
    vendor.subscription.subscriptionUrl !== null &&
    !UNPAID_SUBSCRIPTION_STATUSES.includes(vendor.subscription.status);
  const assign = useMutation({
    mutationFn: () => withReauth(() => api("PUT", `/v1/cloud/operator/vendors/${vendor.id}/plan`, { planKey })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: OPERATOR_VENDORS_KEY }),
  });
  return (
    <FormSection
      title={t`Assign a plan`}
      description={t`The owners are told. A vendor that pays a subscription only takes a custom or internal plan.`}
    >
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          assign.mutate();
        }}
      >
        <div className="flex-1">
          <Field label={t`Plan`} htmlFor={selectId}>
            <Select id={selectId} value={planKey} onChange={(event) => setPlanKey(event.target.value)}>
              {(plans.data?.data ?? [])
                .filter(
                  (plan) => plan.kind !== "standard" || !paysSubscription || plan.planKey === vendor.plan?.planKey,
                )
                .map((plan) => (
                  <option key={plan.id} value={plan.planKey}>
                    {plan.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <Button
          type="submit"
          isLoading={assign.isPending}
          disabled={planKey === "" || planKey === vendor.plan?.planKey}
        >
          <Trans>Assign plan</Trans>
        </Button>
      </form>
      <FormError error={assign.error ?? plans.error} />
    </FormSection>
  );
}

function MembersSection({ vendor }: { vendor: VendorDetail }) {
  const { t, i18n } = useLingui();
  const withReauth = useReauth();
  const reset = useMutation({
    mutationFn: (userId: string) =>
      withReauth(() => api("POST", `/v1/cloud/operator/vendors/${vendor.id}/users/${userId}/second-factor-reset`)),
  });
  return (
    <FormSection
      title={t`Members`}
      description={t`Reset the second factor only when the user asks for it. The owners are told.`}
    >
      <ul className="flex flex-col divide-y rounded-lg border">
        {vendor.members.map((member) => (
          <li key={member.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 break-all" translate="no">
              {member.email}
            </span>
            <span className="text-muted-foreground text-sm">{i18n._(memberRoleLabel(member.role))}</span>
            {!member.isInstanceOperator && (
              <ConfirmButton
                variant="outline"
                size="sm"
                title={t`Reset the second factor of ${member.email}?`}
                description={t`The user loses the authenticator and passkeys and their sessions close. They set it up again on the next sign-in.`}
                confirmLabel={t`Reset second factor`}
                onConfirm={() => reset.mutate(member.userId)}
              >
                <Trans>Reset second factor</Trans>
              </ConfirmButton>
            )}
          </li>
        ))}
      </ul>
      <FormError error={reset.error} />
      {reset.isSuccess && (
        <p role="status" className="text-sm">
          <Trans>The second factor was reset.</Trans>
        </p>
      )}
    </FormSection>
  );
}

function KeySection({ vendor }: { vendor: VendorDetail }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const rotate = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/cloud/operator/vendors/${vendor.id}/key-rotation`)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: OPERATOR_VENDORS_KEY }),
  });
  return (
    <FormSection
      title={t`Data key`}
      description={t`Starts the rotation of the data key now. Everything sealed with the old version is re-encrypted in the background.`}
    >
      <div>
        <ConfirmButton
          variant="outline"
          title={t`Rotate the data key of ${vendor.name}?`}
          description={t`The rotation runs in the background and the owners are told.`}
          confirmLabel={t`Rotate key`}
          onConfirm={() => rotate.mutate()}
        >
          <Trans>Rotate data key</Trans>
        </ConfirmButton>
      </div>
      <FormError error={rotate.error} />
    </FormSection>
  );
}

function SuspensionSection({ vendor }: { vendor: VendorDetail }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const reasonId = useId();
  const noteId = useId();
  const [form, setForm] = useState({ reason: "abuse", note: "", blockInstances: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: OPERATOR_VENDORS_KEY });
  const suspend = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", `/v1/cloud/operator/vendors/${vendor.id}/suspension`, {
          reason: form.reason,
          note: form.note.trim() === "" ? null : form.note.trim(),
          blockInstances: blocksInstances,
        }),
      ),
    onSuccess: refresh,
  });
  const lift = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/cloud/operator/vendors/${vendor.id}/suspension`)),
    onSuccess: refresh,
  });
  const current = vendor.suspensionDetail;
  const blocksInstances = form.reason === "legal" && form.blockInstances;
  const needsNote = blocksInstances && form.note.trim() === "";
  return (
    <FormSection
      title={t`Suspension`}
      description={t`Stops the dashboard, API keys and new checkouts. Paid orders, renewals and instances keep working unless a legal suspension blocks the instances.`}
    >
      {current && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          <div className="min-w-0">
            <p className="font-medium">
              {current.reason === "legal" ? (
                <Trans>Suspended for a legal reason on {formatDate(current.at)}</Trans>
              ) : (
                <Trans>Suspended for abuse on {formatDate(current.at)}</Trans>
              )}
            </p>
            {current.note && <p className="break-words text-muted-foreground">{current.note}</p>}
          </div>
          <ConfirmButton
            variant="outline"
            size="sm"
            title={t`Lift the suspension of ${vendor.name}?`}
            confirmLabel={t`Lift suspension`}
            onConfirm={() => lift.mutate()}
          >
            <Trans>Lift suspension</Trans>
          </ConfirmButton>
        </div>
      )}
      <div className="flex flex-col gap-3">
        <Field label={t`Reason`} htmlFor={reasonId}>
          <Select
            id={reasonId}
            value={form.reason}
            onChange={(event) => setForm({ ...form, reason: event.target.value })}
          >
            <option value="abuse">{t`Abuse`}</option>
            <option value="legal">{t`Legal`}</option>
          </Select>
        </Field>
        <Field label={t`Note`} htmlFor={noteId} hint={blocksInstances ? t`Required to stop the instances.` : undefined}>
          <Textarea
            id={noteId}
            maxLength={2000}
            required={blocksInstances}
            value={form.note}
            onChange={(event) => setForm({ ...form, note: event.target.value })}
          />
        </Field>
        {form.reason === "legal" && (
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={form.blockInstances}
              onChange={(event) => setForm({ ...form, blockInstances: event.target.checked })}
            />
            <Trans>Also stop the instances (needs a note)</Trans>
          </label>
        )}
        <div>
          <ConfirmButton
            variant="outline"
            isLoading={suspend.isPending}
            disabled={needsNote}
            title={current ? t`Update the suspension of ${vendor.name}?` : t`Suspend ${vendor.name}?`}
            description={
              blocksInstances
                ? t`The dashboard, API keys and new checkouts stop, and the instances of its customers stop too. The owners are told.`
                : t`The dashboard, API keys and new checkouts stop. Paid orders, renewals and instances keep working. The owners are told.`
            }
            confirmLabel={current ? t`Update suspension` : t`Suspend vendor`}
            onConfirm={() => suspend.mutate()}
          >
            {current ? <Trans>Update suspension</Trans> : <Trans>Suspend vendor</Trans>}
          </ConfirmButton>
        </div>
      </div>
      <FormError error={suspend.error ?? lift.error} />
    </FormSection>
  );
}

function AlertsSection({ vendorId }: { vendorId: string }) {
  const { t } = useLingui();
  const alerts = useInfiniteQuery(vendorEventsQuery(vendorId));
  const items = itemsOf(alerts.data);
  return (
    <FormSection
      title={t`Billing alerts and operator trail`}
      description={t`Double checkouts, refunds, disputes, operator actions and support access views of this vendor.`}
    >
      <Table label={t`Billing alerts and operator trail`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>When</Trans>
            </Th>
            <Th>
              <Trans>Event</Trans>
            </Th>
            <Th>
              <Trans>Detail</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={3}
            isLoading={alerts.isPending}
            error={alerts.error}
            isEmpty={items.length === 0}
            emptyIcon={ScrollText}
            emptyTitle={t`Nothing to review`}
          />
          {items.map((event) => (
            <TableRow key={event.id}>
              <Td className="whitespace-nowrap">{formatDateTime(event.at)}</Td>
              <Td translate="no">
                <Badge tone={event.action.startsWith("billing.") ? "warning" : "neutral"}>{event.action}</Badge>
              </Td>
              <Td className="max-w-64 break-words font-mono text-xs" translate="no">
                {Object.entries(event.data)
                  .map(([key, value]) => `${key}=${cellText(value)}`)
                  .join(" ")}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={alerts} />
    </FormSection>
  );
}

function VendorBody({ vendorId }: { vendorId: string }) {
  const vendor = useQuery(vendorQuery(vendorId));
  if (!vendor.data) {
    return <LoadingOrError error={vendor.error} />;
  }
  return (
    <div className="flex flex-col gap-8">
      <SummarySection vendor={vendor.data} />
      <PlanSection key={vendor.data.plan?.planKey ?? "none"} vendor={vendor.data} />
      <SupportSection vendor={vendor.data} />
      <MembersSection vendor={vendor.data} />
      <KeySection vendor={vendor.data} />
      <SuspensionSection vendor={vendor.data} />
      <AlertsSection vendorId={vendorId} />
    </div>
  );
}

export function VendorSheet({ vendorId, onClose }: { vendorId: string | null; onClose: () => void }) {
  const { t } = useLingui();
  const name = useQuery({ ...vendorQuery(vendorId ?? ""), enabled: vendorId !== null }).data?.name;
  return (
    <Sheet open={vendorId !== null} onClose={onClose} title={name ?? t`Vendor`}>
      {vendorId !== null && <VendorBody vendorId={vendorId} />}
    </Sheet>
  );
}
