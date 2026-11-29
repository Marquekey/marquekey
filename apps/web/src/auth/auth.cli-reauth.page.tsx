import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";
import { useMe } from "../infra/session.ts";

export const route = "/cli-reauth/$id";

export const operation = "cliLogins.get";

interface CliReauth {
  id: string;
  clientName: string;
  clientVersion: string;
  hostname: string;
  os: string;
  arch: string;
  approximateIp: string | null;
  isOtherIp: boolean;
  requestedAt: string;
  expiresAt: string;
}

type Outcome = "confirmed" | "denied";

function RequestDetails({ request }: { request: CliReauth }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
      <dt className="text-muted-foreground">
        <Trans>Client</Trans>
      </dt>
      <dd className="break-words" translate="no">
        {request.clientName} {request.clientVersion}
      </dd>
      <dt className="text-muted-foreground">
        <Trans>Computer</Trans>
      </dt>
      <dd className="break-words" translate="no">
        {request.hostname} ({request.os}/{request.arch})
      </dd>
      <dt className="text-muted-foreground">
        <Trans>IP address</Trans>
      </dt>
      <dd className="tabular-nums" translate="no">
        {request.approximateIp ?? "-"}
      </dd>
      <dt className="text-muted-foreground">
        <Trans>Requested</Trans>
      </dt>
      <dd className="tabular-nums">{formatDateTime(request.requestedAt)}</dd>
    </dl>
  );
}

function Review({ request, onDone }: { request: CliReauth; onDone: (outcome: Outcome) => void }) {
  const withReauth = useReauth();
  const confirm = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/cli-logins/${request.id}/confirm`)),
    onSuccess: () => onDone("confirmed"),
  });
  const deny = useMutation({
    mutationFn: () => api("POST", `/v1/cli-logins/${request.id}/deny`),
    onSuccess: () => onDone("denied"),
  });
  const isBusy = confirm.isPending || deny.isPending;
  return (
    <div className="flex flex-col gap-5">
      <RequestDetails request={request} />
      {request.isOtherIp && (
        <p role="alert" className="rounded-lg border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-sm">
          <Trans>
            This request comes from another IP address than yours. Deny it unless you are sure you started it.
          </Trans>
        </p>
      )}
      <p className="text-pretty text-sm">
        <Trans>A CLI session of yours asks to confirm it is you before a security action.</Trans>{" "}
        <strong className="font-medium">
          <Trans>Only confirm if you ran a command in your terminal just now.</Trans>
        </strong>
      </p>
      <FormError error={confirm.error ?? deny.error} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={isBusy} isLoading={deny.isPending} onClick={() => deny.mutate()}>
          <Trans>Deny</Trans>
        </Button>
        <Button disabled={isBusy} isLoading={confirm.isPending} onClick={() => confirm.mutate()}>
          <Trans>Confirm it is me</Trans>
        </Button>
      </div>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const { email } = useMe().user;
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const request = useQuery({
    queryKey: ["cli-reauth", id],
    queryFn: () => api<CliReauth>("GET", `/v1/cli-logins/${id}`),
    retry: false,
    enabled: outcome === null,
  });
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 py-4 sm:py-10">
      <title>{t`Confirm it is you in the CLI`}</title>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]">
          <ShieldCheck aria-hidden="true" className="size-4.5 text-ring" />
        </span>
        <div className="min-w-0">
          <h1 className="text-balance font-semibold text-[28px] leading-tight tracking-[-0.03em]">
            {t`Confirm it is you in the CLI`}
          </h1>
          <p className="mt-1 text-pretty text-muted-foreground text-sm">
            <Trans>Signed in as {email}.</Trans>
          </p>
        </div>
      </div>
      <section className="rounded-2xl border bg-card p-5 shadow-[0_1px_0_rgb(0_0_0/0.03)] sm:p-7">
        {outcome === "confirmed" && (
          <Notice>
            <Trans>Confirmed. Go back to your terminal; it continues by itself.</Trans>
          </Notice>
        )}
        {outcome === "denied" && (
          <Notice tone="warning">
            <Trans>Denied. The terminal stops waiting.</Trans>
          </Notice>
        )}
        {outcome === null && !request.data && <LoadingOrError error={request.error} />}
        {outcome === null && request.data && <Review request={request.data} onDone={setOutcome} />}
      </section>
    </div>
  );
}
