import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { Card, CardContent } from "@marquekey/ui/card.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, FileText, RefreshCw } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { CAPABILITY_LABELS } from "../capabilities/capabilities.labels.ts";
import { CAPABILITIES_KEY, type CapabilityState, capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { api } from "../infra/api.ts";
import type { NavEntry } from "../infra/pages.ts";
import {
  isActive,
  MARQUEKEY_LICENSE_KEY,
  type MarquekeyLicense,
  marquekeyLicenseQuery,
  type OfflineRequest,
} from "./license.queries.ts";
import { salesUrlOf } from "./license.sales.ts";

export const route = "/organization/license";

export const nav: NavEntry = { section: "organization", label: msg`License`, icon: BadgeCheck, isOperatorOnly: true };

const STATE_LABELS = {
  poc: msg`Proof of concept`,
  valid: msg`Valid`,
  grace: msg`In grace period`,
  expired: msg`Expired`,
  unlicensed: msg`No license`,
} as const satisfies Record<MarquekeyLicense["state"], MessageDescriptor>;

const STATE_TONES = {
  poc: "neutral",
  valid: "success",
  grace: "warning",
  expired: "destructive",
  unlicensed: "neutral",
} as const;

const REASONS: Record<string, MessageDescriptor> = {
  license_expired: msg`The license or the certificate of its issuer reached its end.`,
  revoked_issuer: msg`The issuer of this license was revoked. Ask for a new license.`,
  clock_rollback: msg`The clock of this server moved back. Fix the clock and refresh the license.`,
};

function rejectionReason(error: unknown): MessageDescriptor | null {
  if (!(error instanceof ApiError) || error.code !== "marquekey_license_rejected") {
    return null;
  }
  const reason = error.problem.reason;
  return typeof reason === "string" ? (REASONS[reason] ?? null) : null;
}

function LicenseError({ error }: { error: unknown }) {
  const { i18n } = useLingui();
  const reason = rejectionReason(error);
  return <FormError error={reason ? new Error(i18n._(reason)) : error} />;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

function CapabilityList({ items }: { items: CapabilityState[] }) {
  const { t, i18n } = useLingui();
  return (
    <ul aria-label={t`Enterprise capabilities`} className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {items.map((item) => {
        const { limit } = item;
        const hasLimit = item.limitKey !== null && item.status === "enabled";
        return (
          <li key={item.capability} className="flex items-center justify-between gap-3 border-b py-2 last:border-b-0">
            <span className="min-w-0">
              {i18n._(CAPABILITY_LABELS[item.capability])}
              {hasLimit && (
                <span className="ml-2 text-muted-foreground tabular-nums">
                  {limit === null ? <Trans>no limit</Trans> : <Trans>up to {limit}</Trans>}
                </span>
              )}
            </span>
            <Badge tone={item.status === "enabled" ? "success" : "neutral"} hasGlyph>
              {item.status === "enabled" ? t`On` : t`Off`}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

function StatusCard({ status, onChanged }: { status: MarquekeyLicense; onChanged: (next: MarquekeyLicense) => void }) {
  const { t, i18n } = useLingui();
  const refresh = useMutation({
    mutationFn: () => api<MarquekeyLicense>("POST", "/v1/marquekey-license/refresh"),
    onSuccess: onChanged,
  });
  const deactivate = useMutation({
    mutationFn: () => api<MarquekeyLicense>("POST", "/v1/marquekey-license/deactivate"),
    onSuccess: onChanged,
  });
  const { license, state, reason } = status;
  const reasonText = reason && REASONS[reason];
  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-2">
            <p data-testid="license-state">
              <Badge tone={STATE_TONES[state]} hasGlyph>
                {i18n._(STATE_LABELS[state])}
              </Badge>
            </p>
            <p className="text-balance font-semibold text-xl tracking-tight">
              {state === "poc" && <Trans>Every capability is on while this build has no license key.</Trans>}
              {state === "unlicensed" && (
                <Trans>Community edition: everything except the Enterprise capabilities.</Trans>
              )}
              {state === "valid" && license && <Trans>Enterprise until {formatDate(license.expiresAt)}</Trans>}
              {state === "grace" && license && (
                <Trans>The license ended. Enterprise stops on {formatDate(license.graceUntil)}.</Trans>
              )}
              {state === "expired" && <Trans>Enterprise capabilities are off. Your data stays as it is.</Trans>}
            </p>
            {reasonText && <p className="text-muted-foreground text-sm">{i18n._(reasonText)}</p>}
          </div>
          {license && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button variant="outline" size="sm" isLoading={refresh.isPending} onClick={() => refresh.mutate()}>
                <RefreshCw aria-hidden="true" />
                <Trans>Refresh now</Trans>
              </Button>
              <ConfirmButton
                variant="outline"
                size="sm"
                isLoading={deactivate.isPending}
                title={t`Deactivate the license`}
                description={t`The Enterprise capabilities turn off on this server and the license can be activated on another one. Nothing is deleted.`}
                confirmLabel={t`Deactivate`}
                onConfirm={() => deactivate.mutate()}
              >
                <Trans>Deactivate</Trans>
              </ConfirmButton>
            </div>
          )}
        </div>
        {license && (
          <dl className="grid gap-4 border-t pt-4 sm:grid-cols-3">
            <Detail label={t`License`}>
              <code translate="no" className="font-mono text-xs">
                {license.id}
              </code>
            </Detail>
            <Detail label={t`Issued`}>{formatDate(license.issuedAt)}</Detail>
            <Detail label={t`Renews by`}>{formatDate(license.expiresAt)}</Detail>
          </dl>
        )}
        <LicenseError error={refresh.error ?? deactivate.error} />
      </CardContent>
    </Card>
  );
}

function ActivateSection({ onChanged }: { onChanged: (next: MarquekeyLicense) => void }) {
  const { t } = useLingui();
  const keyId = useId();
  const [licenseKey, setLicenseKey] = useState("");
  const activate = useMutation({
    mutationFn: () => api<MarquekeyLicense>("POST", "/v1/marquekey-license/activate", { licenseKey }),
    onSuccess: onChanged,
  });
  return (
    <FormSection
      title={t`Activate a license`}
      description={t`Paste the license key you got when you bought Marquekey Enterprise.`}
    >
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          activate.mutate();
        }}
      >
        <div className="flex-1">
          <Field label={t`License key`} htmlFor={keyId}>
            <Input
              id={keyId}
              required
              autoComplete="off"
              spellCheck={false}
              value={licenseKey}
              onChange={(event) => setLicenseKey(event.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" isLoading={activate.isPending}>
          <Trans>Activate</Trans>
        </Button>
      </form>
      <LicenseError error={activate.error} />
    </FormSection>
  );
}

function OfflineSection({ onChanged }: { onChanged: (next: MarquekeyLicense) => void }) {
  const { t } = useLingui();
  const keyId = useId();
  const fileId = useId();
  const [licenseKey, setLicenseKey] = useState("");
  const [bundle, setBundle] = useState("");
  const request = useMutation({
    mutationFn: () =>
      api<OfflineRequest>(
        "POST",
        "/v1/marquekey-license/offline-request",
        licenseKey.trim() ? { licenseKey: licenseKey.trim() } : {},
      ),
  });
  const install = useMutation({
    mutationFn: () => api<MarquekeyLicense>("POST", "/v1/marquekey-license/install", { bundle }),
    onSuccess: (next) => {
      setBundle("");
      onChanged(next);
    },
  });
  return (
    <FormSection
      title={t`Activate without network`}
      description={t`Generate a request, take it to the license portal from a computer with network and install the file it returns.`}
    >
      <Card>
        <CardContent className="flex flex-col gap-6">
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              request.mutate();
            }}
          >
            <Field
              label={t`License key`}
              htmlFor={keyId}
              error={fieldMessageOf(request.error, "licenseKey")}
              hint={t`Leave it empty to renew the license installed on this server.`}
            >
              <Input
                id={keyId}
                autoComplete="off"
                spellCheck={false}
                value={licenseKey}
                onChange={(event) => setLicenseKey(event.target.value)}
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" variant="outline" isLoading={request.isPending}>
                <Trans>Generate request</Trans>
              </Button>
            </div>
            <FormError error={request.error} />
            {request.data && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">
                    <Trans>Request for the license portal</Trans>
                  </span>
                  <CopyButton value={request.data.request} label={t`Copy the request`} />
                </div>
                <Textarea isCode readOnly aria-label={t`Request for the license portal`} value={request.data.request} />
              </div>
            )}
          </form>
          <form
            className="flex flex-col gap-3 border-t pt-6"
            onSubmit={(event) => {
              event.preventDefault();
              install.mutate();
            }}
          >
            <Field label={t`License file`} htmlFor={fileId} hint={t`Choose the file or paste its contents.`}>
              <div className="flex flex-col gap-2">
                <Dropzone
                  id={`${fileId}-file`}
                  accept=".license,.txt,text/plain"
                  icon={FileText}
                  title={<Trans>Drop the license file here, or choose it</Trans>}
                  onFile={(file) => void file.text().then((text) => setBundle(text.trim()))}
                />
                <Textarea
                  isCode
                  id={fileId}
                  required
                  value={bundle}
                  onChange={(event) => setBundle(event.target.value)}
                />
              </div>
            </Field>
            <LicenseError error={install.error} />
            <div className="flex justify-end">
              <Button type="submit" disabled={bundle.trim() === ""} isLoading={install.isPending}>
                <Trans>Install license</Trans>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const status = useQuery(marquekeyLicenseQuery);
  const capabilities = useQuery(capabilitiesQuery);
  const onChanged = (next: MarquekeyLicense) => {
    queryClient.setQueryData(MARQUEKEY_LICENSE_KEY, next);
    return queryClient.invalidateQueries({ queryKey: CAPABILITIES_KEY });
  };
  const data = status.data;
  const salesHref = safeHref(salesUrlOf(data?.upgradeUrl ?? null));
  const items = (capabilities.data?.items ?? []).filter((item) => item.tier === "enterprise");
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        icon={BadgeCheck}
        title={t`License`}
        description={t`The license of this Marquekey server and the Enterprise capabilities it turns on.`}
      />
      {!status.data && <LoadingOrError error={status.error} />}
      {data && (
        <>
          <StatusCard status={data} onChanged={onChanged} />
          {data.state === "grace" && (
            <Notice tone="warning">
              <Trans>Renew the license or refresh it now to keep the Enterprise capabilities.</Trans>
            </Notice>
          )}
          <FormSection
            title={t`Enterprise capabilities`}
            description={t`Community has everything else, without limits. Turning a capability off never deletes what you made with it.`}
          >
            <CapabilityList items={items} />
            {!isActive(data.state) && data.state !== "poc" && salesHref && (
              <div>
                <a
                  href={salesHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ size: "sm" })}
                >
                  <Trans>Contact sales</Trans>
                </a>
              </div>
            )}
          </FormSection>
          {!isActive(data.state) && data.state !== "poc" && <ActivateSection onChanged={onChanged} />}
          {data.state !== "poc" && <OfflineSection onChanged={onChanged} />}
        </>
      )}
    </div>
  );
}
