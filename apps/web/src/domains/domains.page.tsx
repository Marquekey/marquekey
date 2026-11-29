import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { DOMAINS_KEY, type Domain, domainsQuery } from "./domains.queries.ts";

export const route = "/organization/domains";

export const permission: Permission = "domains:manage";

export const nav: NavEntry = { section: "organization", label: msg`Domains`, icon: Globe };

function RecordRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex items-center gap-2 rounded-lg border bg-background py-1 pr-1 pl-3">
        <code translate="no" className="min-w-0 flex-1 break-all font-mono text-xs">
          {value}
        </code>
        <CopyButton value={value} label={label} />
      </div>
    </div>
  );
}

function DomainCard({ domain }: { domain: Domain }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: DOMAINS_KEY });
  const check = useMutation({
    mutationFn: () => api<{ check: { verified: boolean } }>("POST", `/v1/domains/${domain.id}/check`),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => api("DELETE", `/v1/domains/${domain.id}`), onSuccess: refresh });
  return (
    <li className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 translate="no" className="min-w-0 flex-1 break-all font-semibold">
          {domain.hostname}
        </h2>
        {domain.status === "verified" ? (
          <Badge tone="success" hasGlyph>
            <Trans>Verified</Trans>
          </Badge>
        ) : (
          <Badge tone="warning" hasGlyph>
            <Trans>Waiting for the TXT record</Trans>
          </Badge>
        )}
      </div>
      {domain.status === "pending" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <RecordRow label={t`Record name`} value={domain.verificationRecord.name} />
          <RecordRow label={t`TXT value`} value={domain.verificationRecord.value} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {domain.status === "pending" && (
          <Button variant="outline" size="sm" isLoading={check.isPending} onClick={() => check.mutate()}>
            <Trans>Check now</Trans>
          </Button>
        )}
        <ConfirmButton
          variant="ghost"
          size="sm"
          isLoading={remove.isPending}
          title={t`Remove ${domain.hostname}?`}
          description={t`The domain stops counting as verified. Adding it again needs a new TXT record.`}
          confirmLabel={t`Remove domain`}
          onConfirm={() => remove.mutate()}
        >
          <Trans>Remove</Trans>
        </ConfirmButton>
        {domain.lastCheckedAt && (
          <span className="text-muted-foreground text-xs">
            <Trans>Last checked {formatDateTime(domain.lastCheckedAt)}</Trans>
          </span>
        )}
      </div>
      {check.data && !check.data.check.verified && (
        <p role="status" className="text-sm text-warning">
          <Trans>The record is not visible at every nameserver yet. DNS changes can take a few minutes.</Trans>
        </p>
      )}
      <FormError error={check.error ?? remove.error} />
    </li>
  );
}

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const hostnameId = useId();
  const [hostname, setHostname] = useState("");
  const domains = useInfiniteQuery(domainsQuery);
  const add = useMutation({
    mutationFn: () => api("POST", "/v1/domains", { hostname }),
    onSuccess: async () => {
      setHostname("");
      await queryClient.invalidateQueries({ queryKey: DOMAINS_KEY });
    },
  });
  const items = itemsOf(domains.data);
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <title>{t`Domains`}</title>
      <PageHeader
        icon={Globe}
        title={t`Domains`}
        description={t`Prove that your company controls a domain with a DNS TXT record.`}
      />
      <LiveWrites>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <div className="flex-1">
            <Field label={t`Domain`} htmlFor={hostnameId} error={fieldMessageOf(add.error, "hostname")}>
              <Input
                id={hostnameId}
                required
                spellCheck={false}
                autoComplete="off"
                placeholder="example.com…"
                value={hostname}
                onChange={(event) => setHostname(event.target.value)}
              />
            </Field>
          </div>
          <Button type="submit" isLoading={add.isPending}>
            <Trans>Add domain</Trans>
          </Button>
        </form>
        <FormError error={add.error} />
        {domains.isPending || domains.error ? <LoadingOrError error={domains.error} /> : null}
        {domains.data && items.length === 0 && (
          <EmptyState
            icon={Globe}
            title={t`No domains yet`}
            description={t`Add the domain of your company to verify it.`}
          />
        )}
        <ul className="flex flex-col gap-3">
          {items.map((domain) => (
            <DomainCard key={domain.id} domain={domain} />
          ))}
        </ul>
      </LiveWrites>
      <LoadMore list={domains} />
    </div>
  );
}
