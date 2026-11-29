import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input, useErrorMessage } from "@marquekey/ui/form.tsx";
import { formatDateOrNever, formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Globe } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { brandQuery } from "../brand/brand.queries.ts";
import { api } from "../infra/api.ts";
import { CertificateBadge, CertificateDetails } from "../infra/certificate-state.tsx";
import { LiveWrites } from "../infra/live-writes.tsx";
import type { NavEntry } from "../infra/pages.ts";
import { useIsCloud } from "../infra/session.ts";
import {
  BRAND_DOMAINS_KEY,
  type BrandDomain,
  brandDomainsQuery,
  type DnsRecord,
  DOMAIN_PURPOSES,
  type DomainPurpose,
} from "./brand-domains.queries.ts";

export const route = "/brand/domains";

export const permission: Permission = "brands:manage";

export const nav: NavEntry = { section: "brand", label: msg`Store and portal domains`, icon: Globe };

function RecordRow({ label, record }: { label: string; record: DnsRecord }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="grid gap-1 rounded-lg border bg-background p-2 text-xs sm:grid-cols-[4rem_1fr_1fr]">
        <span className="font-medium">{record.type}</span>
        <span className="flex min-w-0 items-center gap-1">
          <code translate="no" className="min-w-0 flex-1 break-all font-mono">
            {record.name}
          </code>
          <CopyButton value={record.name} label={label} />
        </span>
        <span className="flex min-w-0 items-center gap-1">
          <code translate="no" className="min-w-0 flex-1 break-all font-mono">
            {record.value}
          </code>
          <CopyButton value={record.value} label={label} />
        </span>
      </div>
    </div>
  );
}

function StatusBadge({ domain }: { domain: BrandDomain }) {
  if (domain.status === "verified") {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Verified</Trans>
      </Badge>
    );
  }
  if (domain.status === "failing") {
    return (
      <Badge tone="warning" hasGlyph>
        <Trans>TXT record missing</Trans>
      </Badge>
    );
  }
  if (domain.status === "failed") {
    return (
      <Badge tone="destructive" hasGlyph>
        <Trans>Not serving</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="warning" hasGlyph>
      <Trans>Waiting for the TXT record</Trans>
    </Badge>
  );
}

function DomainDetails({ domain }: { domain: BrandDomain }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: BRAND_DOMAINS_KEY });
  const check = useMutation({
    mutationFn: () => api<{ check: { verified: boolean } }>("POST", `/v1/brand-domains/${domain.id}/check`),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/brand-domains/${domain.id}`),
    onSuccess: refresh,
  });
  const needsTxt = domain.verificationRecord !== null && domain.status !== "verified";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <code translate="no" className="min-w-0 flex-1 break-all font-mono font-semibold text-sm">
          {domain.host}
        </code>
        <StatusBadge domain={domain} />
        <CertificateBadge certificate={domain.certificate} />
      </div>
      <CertificateDetails certificate={domain.certificate} />
      {domain.status === "failing" && domain.graceUntil && (
        <p role="status" className="text-sm text-warning">
          <Trans>
            The TXT record is gone. The domain keeps serving until {formatDateTime(domain.graceUntil)}; then your
            customers get the default address.
          </Trans>
        </p>
      )}
      {domain.status === "failed" && (
        <p role="status" className="text-sm text-destructive">
          <Trans>Your customers get the default address. Add the TXT record again and check the domain.</Trans>
        </p>
      )}
      {needsTxt && domain.verificationRecord && (
        <RecordRow label={t`Verification record`} record={domain.verificationRecord} />
      )}
      {domain.purpose !== "email" && (
        <RecordRow label={t`Point the domain to this server`} record={domain.routingRecord} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {needsTxt && (
          <Button variant="outline" size="sm" isLoading={check.isPending} onClick={() => check.mutate()}>
            <Trans>Check now</Trans>
          </Button>
        )}
        <ConfirmButton
          variant="ghost"
          size="sm"
          isLoading={remove.isPending}
          title={t`Remove ${domain.host}?`}
          description={t`Your customers get the default address right away. Adding the domain again needs a new TXT record.`}
          confirmLabel={t`Remove domain`}
          onConfirm={() => remove.mutate()}
        >
          <Trans>Remove</Trans>
        </ConfirmButton>
        <span className="text-muted-foreground text-xs">
          <Trans>Last checked: {formatDateOrNever(domain.lastCheckedAt)}</Trans>
        </span>
      </div>
      {check.data && !check.data.check.verified && (
        <p role="status" className="text-sm text-warning">
          <Trans>The record is not visible at every nameserver yet. DNS changes can take a few minutes.</Trans>
        </p>
      )}
      <FormError error={check.error ?? remove.error} />
    </div>
  );
}

function AddDomain({ brandId, purpose }: { brandId: string; purpose: DomainPurpose }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const hostId = useId();
  const [host, setHost] = useState("");
  const add = useMutation({
    mutationFn: () => api("POST", `/v1/brands/${brandId}/domains`, { host: host.trim(), purpose }),
    onSuccess: async () => {
      setHost("");
      await queryClient.invalidateQueries({ queryKey: BRAND_DOMAINS_KEY });
    },
    onError: () => document.getElementById(hostId)?.focus(),
  });
  const errorMessage = useErrorMessage();
  const placeholder = { store: "store.example.com", portal: "portal.example.com", email: "mail.example.com" }[purpose];
  return (
    <form
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate();
      }}
    >
      <div className="flex-1">
        <Field label={t`Domain`} htmlFor={hostId} error={add.error ? errorMessage(add.error) : undefined}>
          <Input
            id={hostId}
            required
            maxLength={253}
            spellCheck={false}
            autoComplete="off"
            placeholder={`${placeholder}…`}
            value={host}
            onChange={(event) => {
              setHost(event.target.value);
              add.reset();
            }}
          />
        </Field>
      </div>
      <Button type="submit" isLoading={add.isPending}>
        <Trans>Add domain</Trans>
      </Button>
    </form>
  );
}

function PurposeSection({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-5 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      {children}
    </section>
  );
}

function Purposes({ brandId }: { brandId: string }) {
  const { t } = useLingui();
  const isCloud = useIsCloud();
  const domains = useQuery(brandDomainsQuery(brandId));
  if (!domains.data) {
    return <LoadingOrError error={domains.error} />;
  }
  const byPurpose = new Map(domains.data.map((domain) => [domain.purpose, domain]));
  const portal = byPurpose.get("portal");
  const hasPortal = portal?.status === "verified" || portal?.status === "failing";
  const texts: Record<DomainPurpose, { title: string; description: string }> = {
    store: {
      title: t`Store`,
      description: hasPortal
        ? t`Where your customers buy, like store.example.com.`
        : t`Where your customers buy, like store.example.com. Until you add a portal domain, the portal is at /portal on this domain.`,
    },
    portal: {
      title: t`Portal`,
      description: t`Where your customers manage licenses and billing, like portal.example.com.`,
    },
    email: {
      title: t`Email`,
      description: t`The domain your emails are sent from. It only needs the TXT record.`,
    },
  };
  return (
    <div className="flex flex-col gap-4">
      {DOMAIN_PURPOSES.map((purpose) => {
        const domain = byPurpose.get(purpose);
        return (
          <PurposeSection key={purpose} title={texts[purpose].title} description={texts[purpose].description}>
            {domain ? <DomainDetails domain={domain} /> : <AddDomain brandId={brandId} purpose={purpose} />}
          </PurposeSection>
        );
      })}
      <p className="text-muted-foreground text-sm">
        {isCloud ? (
          <Trans>
            Marquekey gets and renews the certificate of a verified domain by itself once the domain points to this
            server.
          </Trans>
        ) : (
          <Trans>
            The installer's Caddy gets a certificate for a verified domain on its first visit. Without it, the
            certificate comes from your own proxy.
          </Trans>
        )}
      </p>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const brand = useQuery(brandQuery);
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <title>{t`Store and portal domains`}</title>
      <PageHeader
        icon={Globe}
        title={t`Store and portal domains`}
        description={t`Serve your store and portal from your own domains, verified with a DNS TXT record.`}
      />
      {brand.isPending || brand.error ? <LoadingOrError error={brand.error} /> : null}
      {brand.data === null && (
        <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-5">
          <p className="text-sm">
            <Trans>Create the brand first, then add its domains.</Trans>
          </p>
          <Link to="/brand" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Trans>Set up the brand</Trans>
          </Link>
        </div>
      )}
      {brand.data && (
        <LiveWrites operation="brandDomains.create">
          <Purposes brandId={brand.data.id} />
        </LiveWrites>
      )}
    </div>
  );
}
