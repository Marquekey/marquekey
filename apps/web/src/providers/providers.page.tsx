import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, ListTree, RefreshCw, Stethoscope, Unplug } from "lucide-react";
import { useId, useState } from "react";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { api, hasCode } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { STATUS_TONES, useProviderLabels } from "./providers.labels.ts";
import { MappingsPanel } from "./providers.mappings.tsx";
import {
  type LiveProviderSubscription,
  type PaymentProvider,
  PROVIDER_KIND_NAMES,
  PROVIDER_KINDS,
  PROVIDERS_KEY,
  type ProviderKind,
  providersQuery,
} from "./providers.queries.ts";

export const route = "/sales/providers";

export const permission: Permission = "products:manage";

export const nav: NavEntry = { section: "sales", label: msg`Payment sources`, icon: Landmark };

function ConnectDialog({
  open,
  onClose,
  provider,
}: {
  open: boolean;
  onClose: () => void;
  provider: PaymentProvider | null;
}) {
  const { t } = useLingui();
  const [mode] = useMode();
  const queryClient = useQueryClient();
  const ids = { kind: useId(), label: useId(), key: useId(), secret: useId() };
  const [kind, setKind] = useState<ProviderKind>("paddle");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const reset = () => {
    setLabel("");
    setApiKey("");
    setWebhookSecret("");
  };
  const save = useMutation({
    mutationFn: () => {
      const optional = {
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        ...(label.trim() ? { accountLabel: label.trim() } : {}),
      };
      return provider
        ? api("PATCH", `/v1/providers/${provider.id}`, optional)
        : api("POST", "/v1/providers", { kind, ...optional, apiKey: apiKey.trim() });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
      reset();
      onClose();
    },
  });
  const close = () => {
    reset();
    save.reset();
    onClose();
  };
  const environment = mode === "live" ? t`production` : t`sandbox`;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={provider ? t`Update ${provider.accountLabel}` : t`Connect a payment source`}
      description={
        provider
          ? t`Paste a new API key or webhook secret of the same account. Anything you leave empty stays as it is.`
          : t`Use a ${environment} account of the provider. Credentials are stored encrypted and never shown again.`
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        {!provider && (
          <Field label={t`Provider`} htmlFor={ids.kind} error={fieldMessageOf(save.error, "kind")}>
            <Select id={ids.kind} value={kind} onChange={(event) => setKind(event.target.value as ProviderKind)}>
              {PROVIDER_KINDS.map((item) => (
                <option key={item} value={item}>
                  {PROVIDER_KIND_NAMES[item]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t`API key`} htmlFor={ids.key} error={fieldMessageOf(save.error, "apiKey")}>
          <Input
            id={ids.key}
            type="password"
            required={!provider}
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Field>
        <Field
          label={t`Webhook secret`}
          htmlFor={ids.secret}
          error={fieldMessageOf(save.error, "webhookSecret")}
          hint={t`Leave it empty to let Marquekey create the webhook in the provider when it can.`}
        >
          <Input
            id={ids.secret}
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
            value={webhookSecret}
            onChange={(event) => setWebhookSecret(event.target.value)}
          />
        </Field>
        <Field
          label={t`Name`}
          htmlFor={ids.label}
          error={fieldMessageOf(save.error, "accountLabel")}
          hint={t`Optional. Defaults to the name of the account.`}
        >
          <Input
            id={ids.label}
            autoComplete="off"
            maxLength={120}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            {provider ? <Trans>Save</Trans> : <Trans>Connect</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DisconnectDialog({ provider, onClose }: { provider: PaymentProvider | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const confirmId = useId();
  const [confirm, setConfirm] = useState("");
  const [inUse, setInUse] = useState<LiveProviderSubscription[] | null>(null);
  const remove = useMutation({
    mutationFn: (force: boolean) => {
      const query = force ? `?force=true&confirm=${encodeURIComponent(confirm.trim())}` : "";
      return withReauth(() => api("DELETE", `/v1/providers/${provider?.id ?? ""}${query}`));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
      setConfirm("");
      setInUse(null);
      onClose();
    },
    onError: (error) => {
      if (hasCode(error, "provider_in_use") && error instanceof ApiError) {
        setInUse((error.problem.subscriptions as LiveProviderSubscription[] | undefined) ?? []);
      }
    },
  });
  const close = () => {
    setConfirm("");
    setInUse(null);
    remove.reset();
    onClose();
  };
  const isForcing = inUse !== null;
  const label = provider?.accountLabel ?? "";
  return (
    <Dialog
      open={provider !== null}
      onClose={close}
      title={t`Disconnect ${label}?`}
      description={
        isForcing
          ? plural(inUse.length, {
              one: "# live subscription is still paid through this source. Its license keeps running until the end of its period and is marked as not synced.",
              other:
                "# live subscriptions are still paid through this source. Their licenses keep running until the end of their periods and are marked as not synced.",
            })
          : t`New payments of this source stop arriving. Licenses already issued are not changed.`
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          remove.mutate(isForcing);
        }}
      >
        {isForcing && (
          <Field label={t`Type the name of the source to confirm`} htmlFor={confirmId}>
            <Input
              id={confirmId}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder={label}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </Field>
        )}
        {!hasCode(remove.error, "provider_in_use") && <FormError error={remove.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            variant="destructive"
            isLoading={remove.isPending}
            disabled={isForcing && confirm.trim() !== label}
          >
            {isForcing ? <Trans>Disconnect anyway</Trans> : <Trans>Disconnect</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ProviderRow({
  provider,
  canManage,
  isSelected,
  onSelect,
  onUpdate,
  onDisconnect,
}: {
  provider: PaymentProvider;
  canManage: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onUpdate: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const labels = useProviderLabels();
  const check = useMutation({
    mutationFn: () => api<{ isWorking: boolean }>("POST", `/v1/providers/${provider.id}/test`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY }),
  });
  const isConnected = provider.status !== "deleted";
  const actions: RowAction[] = [
    { label: t`Mappings`, icon: ListTree, onSelect },
    ...(canManage && isConnected
      ? [
          { label: t`Check connection`, icon: Stethoscope, onSelect: () => check.mutate() },
          { label: t`Update credentials`, icon: RefreshCw, onSelect: onUpdate },
          { label: t`Disconnect`, icon: Unplug, isDestructive: true, onSelect: onDisconnect },
        ]
      : []),
  ];
  return (
    <TableRow aria-selected={isSelected}>
      <Td>
        <span className="font-medium">{provider.accountLabel}</span>
        <span translate="no" className="block text-muted-foreground text-xs">
          {PROVIDER_KIND_NAMES[provider.kind]}
        </span>
      </Td>
      <Td className="text-sm">{labels.environment[provider.environment]}</Td>
      <Td>
        <Badge tone={STATUS_TONES[provider.status]} hasGlyph>
          {labels.status[provider.status]}
        </Badge>
        {provider.lastError && provider.status !== "active" && (
          <span className="mt-1 block text-muted-foreground text-xs">{provider.lastError}</span>
        )}
        {check.data && (
          <span className="mt-1 block text-xs" role="status">
            {check.data.isWorking ? t`The provider answered and the credentials work.` : t`The check found a problem.`}
          </span>
        )}
        <FormError error={check.error} />
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${provider.accountLabel}`} actions={actions} />
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const canManage = useCan("providers:manage", "write");
  const canEditMappings = useCan("products:manage", "write");
  const capabilities = useQuery(capabilitiesQuery);
  const isLocked = capabilities.data?.items.find((item) => item.capability === "store.providers")?.status === "locked";
  const providers = useInfiniteQuery(providersQuery(mode));
  const items = itemsOf(providers.data);
  const [connecting, setConnecting] = useState<PaymentProvider | null | undefined>(undefined);
  const [disconnecting, setDisconnecting] = useState<PaymentProvider | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items.find((provider) => provider.id === selectedId) ?? items.find((p) => p.status !== "deleted");
  return (
    <>
      <title>{t`Payment sources`}</title>
      <PageHeader
        icon={Landmark}
        title={t`Payment sources`}
        description={
          mode === "live"
            ? t`Paddle, Lemon Squeezy and Polar accounts that sell your licenses. Each payment issues a license on its own.`
            : t`Sandbox accounts of Paddle, Lemon Squeezy and Polar. Test purchases issue test licenses.`
        }
        actions={
          canManage && !isLocked ? (
            <Button onClick={() => setConnecting(null)}>
              <Trans>Connect a source</Trans>
            </Button>
          ) : null
        }
      />
      {isLocked && (
        <div className="mb-4">
          <Notice tone="info">
            <Trans>
              Connecting sources and editing mappings needs a license with more payment providers. Sources already
              connected keep issuing licenses.
            </Trans>
          </Notice>
        </div>
      )}
      <Table label={t`Payment sources`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Source</Trans>
            </Th>
            <Th>
              <Trans>Environment</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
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
            columns={4}
            isLoading={providers.isPending}
            error={providers.error}
            isEmpty={items.length === 0}
            emptyIcon={Landmark}
            emptyTitle={t`No payment source in this mode`}
            emptyDescription={t`Connect one to issue licenses from purchases made outside Stripe.`}
          />
          {items.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              canManage={canManage && !isLocked}
              isSelected={provider.id === selected?.id}
              onSelect={() => setSelectedId(provider.id)}
              onUpdate={() => setConnecting(provider)}
              onDisconnect={() => setDisconnecting(provider)}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={providers} />
      {selected && <MappingsPanel key={selected.id} provider={selected} canEdit={canEditMappings && !isLocked} />}
      {connecting !== undefined && (
        <ConnectDialog
          key={connecting?.id ?? "new"}
          open
          provider={connecting}
          onClose={() => setConnecting(undefined)}
        />
      )}
      <DisconnectDialog provider={disconnecting} onClose={() => setDisconnecting(null)} />
    </>
  );
}
