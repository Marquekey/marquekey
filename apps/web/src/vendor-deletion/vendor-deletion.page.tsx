import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { DELETION_KEY, deletionQuery, type VendorDeletion } from "./vendor-deletion.queries.ts";

export const route = "/organization/delete";

export const permission: Permission = "vendor:delete";

export const nav: NavEntry = { section: "organization", label: msg`Delete vendor`, icon: Trash2, isCloudOnly: true };

function Check({ isDone, title, children }: { isDone: boolean; title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-1.5 border-b py-4 last:border-b-0">
      <p className="font-medium text-sm">
        <span className={isDone ? "text-success" : "text-warning"} aria-hidden="true">
          {isDone ? "✓ " : "! "}
        </span>
        {title}
      </p>
      {children && <div className="flex flex-col gap-2 pl-5 text-muted-foreground text-sm">{children}</div>}
    </li>
  );
}

function renewingOf(deletion: VendorDeletion) {
  return deletion.customerSubscriptions.reduce((sum, account) => sum + account.renewing, 0);
}

function isPlanRenewingOf(deletion: VendorDeletion) {
  return deletion.subscription !== null && !deletion.subscription.cancelAtPeriodEnd;
}

function BeforeDeleting({ deletion }: { deletion: VendorDeletion }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const cancelRenewals = useMutation({
    mutationFn: () =>
      withReauth(() => api<VendorDeletion>("POST", "/v1/cloud/vendor/delete/customer-subscriptions/cancel")),
    onSuccess: (data) => queryClient.setQueryData(DELETION_KEY, data),
  });
  const renewing = renewingOf(deletion);
  const isPlanRenewing = isPlanRenewingOf(deletion);
  return (
    <FormSection
      title={t`Before you delete`}
      description={t`The vendor can be deleted once nothing renews: neither your plan nor the subscriptions of your customers.`}
    >
      <ul className="rounded-xl border bg-card px-5">
        <Check
          isDone={!isPlanRenewing}
          title={isPlanRenewing ? t`Your plan still renews` : t`Your plan does not renew`}
        >
          {isPlanRenewing && (
            <p>
              <Trans>
                Cancel it in{" "}
                <Link to="/billing" className="underline underline-offset-4">
                  Billing
                </Link>
                . Your plan stays until the vendor is deleted and nothing else is charged.
              </Trans>
            </p>
          )}
        </Check>
        <Check
          isDone={renewing === 0}
          title={
            renewing === 0
              ? t`No subscription of your customers renews`
              : plural(renewing, {
                  one: "# subscription of your customers still renews",
                  other: "# subscriptions of your customers still renew",
                })
          }
        >
          {renewing > 0 && (
            <>
              <ul className="flex flex-col gap-1">
                {deletion.customerSubscriptions.map((account) => (
                  <li key={account.connectionId}>
                    <Trans>
                      Stripe account <span translate="no">{account.accountId}</span>: {account.renewing}
                    </Trans>
                  </li>
                ))}
              </ul>
              <p>
                <Trans>
                  Cancel them at the end of their period, so your customers keep what they paid for, or disconnect
                  Stripe in{" "}
                  <Link to="/sales/stripe" className="underline underline-offset-4">
                    Stripe
                  </Link>
                  .
                </Trans>
              </p>
              <div>
                <ConfirmButton
                  variant="outline"
                  title={t`Cancel the subscriptions of your customers?`}
                  description={t`Each one ends at the end of the period already paid; none renews again.`}
                  confirmLabel={t`Cancel at the end of the period`}
                  isLoading={cancelRenewals.isPending}
                  onConfirm={() => cancelRenewals.mutate()}
                >
                  <Trans>Cancel at the end of the period</Trans>
                </ConfirmButton>
              </div>
              <FormError error={cancelRenewals.error} />
            </>
          )}
        </Check>
        <Check
          isDone={deletion.rootsWithoutBackup.length === 0}
          title={
            deletion.rootsWithoutBackup.length === 0
              ? t`Every root of live has a backup`
              : t`Some roots of live were never downloaded`
          }
        >
          {deletion.rootsWithoutBackup.length > 0 && (
            <p>
              <Trans>
                Download the .mkroot of {deletion.rootsWithoutBackup.map((root) => root.productName).join(", ")} in{" "}
                <Link to="/trust" className="underline underline-offset-4">
                  Trust
                </Link>{" "}
                if you will issue licenses for those products elsewhere. It is gone once the vendor is deleted.
              </Trans>
            </p>
          )}
        </Check>
        <Check
          isDone={deletion.activeInstances === 0}
          title={plural(deletion.activeInstances, {
            one: "# instance is active in live",
            other: "# instances are active in live",
          })}
        >
          {deletion.activeInstances > 0 && (
            <p>
              <Trans>
                They keep their last license until it expires and its grace ends; they get no new one after the
                deletion.
              </Trans>
            </p>
          )}
          {deletion.movedInstances > 0 && (
            <p>
              {plural(deletion.movedInstances, {
                one: "# of them still talks to cloud instead of your self-hosted server; it stops following it once the vendor is deleted.",
                other:
                  "# of them still talk to cloud instead of your self-hosted server; they stop following it once the vendor is deleted.",
              })}
            </p>
          )}
        </Check>
      </ul>
    </FormSection>
  );
}

function DeleteForm({ deletion }: { deletion: VendorDeletion }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState("");
  const hintId = useId();
  const isMoving = deletion.status === "moving";
  const isBlocked = isMoving || isPlanRenewingOf(deletion) || renewingOf(deletion) > 0;
  const request = useMutation({
    mutationFn: () => withReauth(() => api<VendorDeletion>("POST", "/v1/cloud/vendor/delete", { confirm })),
    onSuccess: (data) => queryClient.setQueryData(DELETION_KEY, data),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    request.mutate();
  };
  return (
    <FormSection
      title={t`Delete this vendor`}
      description={t`The store and the checkout stop at once. During the grace period you can cancel; when it ends, every license, customer and key of this vendor is deleted for good.`}
    >
      <FormCard
        id="vendor-delete"
        label={t`Delete this vendor`}
        onSubmit={submit}
        actions={
          <Button
            type="submit"
            variant="destructive"
            isLoading={request.isPending}
            disabled={isBlocked || confirm !== deletion.slug}
            aria-describedby={isBlocked ? hintId : undefined}
          >
            <Trans>Delete vendor</Trans>
          </Button>
        }
      >
        <Field
          label={t`Type ${deletion.slug} to confirm`}
          htmlFor="vendor-delete-confirm"
          error={fieldMessageOf(request.error, "confirm")}
        >
          <Input
            id="vendor-delete-confirm"
            name="confirm"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            translate="no"
          />
        </Field>
        {isBlocked && (
          <p id={hintId} className="text-muted-foreground text-sm">
            {isMoving ? (
              <Trans>Finish or cancel the move to self-hosted first.</Trans>
            ) : (
              <Trans>
                Stop every renewal first: cancel your plan in Billing and the subscriptions of your customers.
              </Trans>
            )}
          </p>
        )}
        <FormError error={request.error} />
      </FormCard>
    </FormSection>
  );
}

function Deleting({ deletion }: { deletion: VendorDeletion }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => withReauth(() => api<VendorDeletion>("POST", "/v1/cloud/vendor/delete/cancel")),
    onSuccess: (data) => queryClient.setQueryData(DELETION_KEY, data),
  });
  return (
    <FormSection title={t`This vendor is being deleted`}>
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
        <Notice tone="warning">
          <Trans>
            The store and the checkout are off. Everything is deleted on {formatDateTime(deletion.purgeAt ?? "")}; until
            then instances keep refreshing and renewals keep coming in.
          </Trans>
        </Notice>
        <div>
          <ConfirmButton
            variant="outline"
            title={t`Cancel the deletion?`}
            description={t`The store and the checkout work again.`}
            confirmLabel={t`Keep this vendor`}
            isLoading={cancel.isPending}
            onConfirm={() => cancel.mutate()}
          >
            <Trans>Keep this vendor</Trans>
          </ConfirmButton>
        </div>
        <FormError error={cancel.error} />
      </div>
    </FormSection>
  );
}

function Body({ deletion }: { deletion: VendorDeletion }) {
  if (deletion.status === "deleting") {
    return <Deleting deletion={deletion} />;
  }
  return (
    <>
      <BeforeDeleting deletion={deletion} />
      <DeleteForm deletion={deletion} />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  const deletion = useQuery(deletionQuery);
  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <title>{t`Delete vendor`}</title>
      <PageHeader
        icon={Trash2}
        title={t`Delete vendor`}
        description={t`Leave cloud for good. Export your data first if you want to keep it.`}
      />
      {deletion.data ? (
        <LiveWrites>
          <Body deletion={deletion.data} />
        </LiveWrites>
      ) : (
        <LoadingOrError error={deletion.error} />
      )}
    </div>
  );
}
