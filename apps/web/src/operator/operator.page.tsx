import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatDateOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Server } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { useIsCloud } from "../infra/session.ts";
import { EmailSection } from "../platform/platform.email.tsx";
import { InstanceSettingsSection } from "../platform/platform.instance-settings.tsx";
import { PublicUrlSection } from "../platform/platform.public-url.tsx";
import { useInstanceSettings } from "../platform/platform.queries.ts";
import { CloudBillingSection } from "./operator.billing.tsx";
import { PLATFORM_TOKENS_KEY, platformTokensQuery } from "./operator.queries.ts";
import { SocialProvidersSection } from "./operator.social.tsx";
import { TurnstileSection } from "./operator.turnstile.tsx";

export const route = "/organization/instance";

export const nav: NavEntry = { section: "organization", label: msg`Instance`, icon: Server, isOperatorOnly: true };

function TokensSection() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const nameId = useId();
  const daysId = useId();
  const [name, setName] = useState("");
  const [typedDays, setDays] = useState<string | null>(null);
  const settings = useInstanceSettings();
  const maxValue = settings.data?.settings.find((setting) => setting.name === "platformTokens.maxDays")?.value;
  const maxDays = typeof maxValue === "number" ? maxValue : null;
  const days = typedDays ?? String(Math.min(30, maxDays ?? 30));
  const tokens = useInfiniteQuery(platformTokensQuery);
  const refresh = () => queryClient.invalidateQueries({ queryKey: PLATFORM_TOKENS_KEY });
  const create = useMutation({
    mutationFn: () =>
      withReauth(() => api<{ secret: string }>("POST", "/v1/platform-tokens", { name, expiresInDays: Number(days) })),
    onSuccess: async () => {
      setName("");
      setDays(null);
      await refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api("DELETE", `/v1/platform-tokens/${id}`),
    onSuccess: refresh,
  });
  const items = itemsOf(tokens.data);
  return (
    <FormSection
      title={t`Operator tokens`}
      description={t`Read-only tokens for monitoring and automation of the instance. They never change anything.`}
    >
      {create.data && <SecretShownOnce label={t`Your new operator token`} value={create.data.secret} />}
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <div className="flex-1">
          <Field label={t`Name`} htmlFor={nameId}>
            <Input
              id={nameId}
              required
              maxLength={100}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </div>
        <div className="sm:w-36">
          <Field label={t`Days`} htmlFor={daysId}>
            <Input
              id={daysId}
              type="number"
              inputMode="numeric"
              min={1}
              max={maxDays ?? undefined}
              required
              autoComplete="off"
              value={days}
              onChange={(event) => setDays(event.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" isLoading={create.isPending}>
          <Trans>Create token</Trans>
        </Button>
      </form>
      <FormError error={create.error ?? revoke.error} />
      <Table label={t`Operator tokens`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Token</Trans>
            </Th>
            <Th>
              <Trans>Expires</Trans>
            </Th>
            <Th>
              <Trans>Last used</Trans>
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
            columns={5}
            isLoading={tokens.isPending}
            error={tokens.error}
            isEmpty={items.length === 0}
            emptyIcon={Server}
            emptyTitle={t`No operator tokens`}
          />
          {items.map((token) => (
            <TableRow key={token.id}>
              <Td className="break-words font-medium">{token.name}</Td>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {token.prefix}…
                </code>
              </Td>
              <Td className="whitespace-nowrap">{formatDate(token.expiresAt)}</Td>
              <Td className="whitespace-nowrap">{formatDateOrNever(token.lastUsedAt)}</Td>
              <Td align="end">
                {token.status === "active" ? (
                  <ConfirmButton
                    variant="ghost"
                    size="sm"
                    title={t`Revoke ${token.name}?`}
                    description={t`Requests with this token fail right away. This cannot be undone.`}
                    confirmLabel={t`Revoke token`}
                    onConfirm={() => revoke.mutate(token.id)}
                  >
                    <Trans>Revoke</Trans>
                  </ConfirmButton>
                ) : (
                  <Badge>{token.status === "revoked" ? t`Revoked` : t`Expired`}</Badge>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={tokens} />
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  const isCloud = useIsCloud();
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <title>{t`Instance`}</title>
      <PageHeader
        icon={Server}
        title={t`Instance`}
        description={t`Settings that only the operator of this Marquekey server changes.`}
      />
      <PublicUrlSection />
      <EmailSection />
      <SocialProvidersSection />
      {isCloud && <CloudBillingSection />}
      {isCloud && <TurnstileSection />}
      <TokensSection />
      <InstanceSettingsSection />
    </div>
  );
}
