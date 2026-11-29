import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Handshake } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { leaveTo } from "../../infra/mode.ts";
import { portalResellersQuery } from "../../infra/queries.ts";
import { SignedIn } from "../../infra/session.tsx";
import type { PortalReseller } from "../../infra/types.ts";
import { Unavailable } from "../../infra/unavailable.tsx";

export const route = "/resellers";

function isAwaitingSignature(reseller: PortalReseller) {
  return reseller.certificate?.status === "pending";
}

function useStatusLabel(reseller: PortalReseller) {
  const { t } = useLingui();
  const labels: Record<PortalReseller["status"], string> = {
    pending_certificate: isAwaitingSignature(reseller)
      ? t`Request received, waiting for signature`
      : t`Waiting for your certificate request`,
    active: t`Active`,
    suspended: t`Suspended`,
    ended: t`Ended`,
  };
  return labels[reseller.status];
}

function CertificateRequest({ reseller }: { reseller: PortalReseller }) {
  const { t } = useLingui();
  const id = useId();
  const queryClient = useQueryClient();
  const [request, setRequest] = useState("");
  const upload = useMutation({
    mutationFn: () =>
      api<{ status: string }>("POST", `/v1/portal/resellers/${encodeURIComponent(reseller.id)}/certificate-request`, {
        request: request.trim(),
      }),
    onSuccess: async () => {
      setRequest("");
      await queryClient.invalidateQueries({ queryKey: portalResellersQuery.queryKey });
    },
  });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        upload.mutate();
      }}
    >
      <Field
        label={t`Certificate request`}
        htmlFor={id}
        error={fieldMessageOf(upload.error, "request")}
        hint={t`Your server creates this request. Paste it here to get your certificate.`}
      >
        <Textarea
          id={id}
          isCode
          required
          rows={4}
          spellCheck={false}
          value={request}
          onChange={(event) => setRequest(event.target.value)}
        />
      </Field>
      {upload.data?.status === "pending" && (
        <Notice tone="info">
          <Trans>Your request was received. The provider signs it and your server picks up the certificate.</Trans>
        </Notice>
      )}
      <FormError error={upload.error} />
      <Button type="submit" className="self-start" isLoading={upload.isPending}>
        <Trans>Upload request</Trans>
      </Button>
    </form>
  );
}

function BillingButton({ resellerId }: { resellerId: string }) {
  const open = useMutation({
    mutationFn: () =>
      api<{ url: string }>("POST", `/v1/portal/resellers/${encodeURIComponent(resellerId)}/billing-portal`),
    onSuccess: ({ url }) => leaveTo(url),
  });
  return (
    <div className="flex flex-col gap-2">
      <FormError error={open.error} />
      <Button variant="outline" className="self-start" isLoading={open.isPending} onClick={() => open.mutate()}>
        <Trans>Manage billing</Trans>
      </Button>
    </div>
  );
}

function ResellerCard({ reseller }: { reseller: PortalReseller }) {
  const statusLabel = useStatusLabel(reseller);
  const isAwaiting = isAwaitingSignature(reseller);
  const exp = reseller.certificate?.exp ?? null;
  const periodEnd = reseller.subscription?.currentPeriodEnd ?? null;
  return (
    <li className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-semibold text-lg tracking-[-0.01em]">{reseller.product.name}</h2>
          {reseller.planName && <p className="text-muted-foreground text-sm">{reseller.planName}</p>}
        </div>
        <Badge tone={reseller.status === "active" ? "success" : "neutral"}>{statusLabel}</Badge>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">
            <Trans>Certificate</Trans>
          </dt>
          <dd>
            {exp && <Trans>Valid until {formatDate(exp)}</Trans>}
            {!exp && isAwaiting && <Trans>Waiting for the signature of the provider</Trans>}
            {!exp && !isAwaiting && <Trans>Not issued yet</Trans>}
          </dd>
        </div>
        {periodEnd && (
          <div>
            <dt className="text-muted-foreground">
              <Trans>Billing</Trans>
            </dt>
            <dd>
              {reseller.subscription?.cancelAtPeriodEnd ? (
                <Trans>Ends on {formatDate(periodEnd)}</Trans>
              ) : (
                <Trans>Renews on {formatDate(periodEnd)}</Trans>
              )}
            </dd>
          </div>
        )}
      </dl>
      {reseller.cutoffAt && reseller.canManageBilling && (
        <Notice tone="info">
          <Trans>
            If you cancel, your certificate stops renewing. The licenses you sold keep working until{" "}
            {formatDate(reseller.cutoffAt)}.
          </Trans>
        </Notice>
      )}
      {reseller.topology === "tenant" && reseller.canManageBilling && (
        <Notice tone="info">
          <Trans>If you cancel, you stop selling. The licenses you sold keep working until their contract ends.</Trans>
        </Notice>
      )}
      {isAwaiting && reseller.status === "pending_certificate" && (
        <Notice tone="info">
          <Trans>Your request was received. The provider signs it and your server picks up the certificate.</Trans>
        </Notice>
      )}
      {reseller.canUploadRequest && !(isAwaiting && reseller.status === "pending_certificate") && (
        <CertificateRequest reseller={reseller} />
      )}
      {reseller.canManageBilling && <BillingButton resellerId={reseller.id} />}
    </li>
  );
}

function Resellers() {
  const { t } = useLingui();
  const resellers = useQuery(portalResellersQuery);
  if (resellers.isError) {
    return <Unavailable error={resellers.error} />;
  }
  if (!resellers.data) {
    return <LoadingOrError error={null} />;
  }
  if (resellers.data.data.length === 0) {
    return (
      <EmptyState
        icon={Handshake}
        title={t`You do not resell any product`}
        description={<Trans>A reseller plan you buy in the store shows up here.</Trans>}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-4">
      {resellers.data.data.map((reseller) => (
        <ResellerCard key={reseller.id} reseller={reseller} />
      ))}
    </ul>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <SignedIn>
      {() => (
        <>
          <title>{t`Resale`}</title>
          <PageHeader
            icon={Handshake}
            title={t`Resale`}
            description={t`Your right to resell, its certificate and billing.`}
          />
          <Resellers />
        </>
      )}
    </SignedIn>
  );
}
