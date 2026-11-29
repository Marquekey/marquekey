import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Pause, Pencil, Play, Send, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { noticeTypesQuery } from "../notifications/notifications.queries.ts";
import {
  CHAT_INTEGRATIONS_KEY,
  CHAT_PROVIDERS,
  type ChatIntegration,
  type ChatProvider,
  type ChatTestResult,
  chatIntegrationsQuery,
} from "./chat-integrations.queries.ts";

export const route = "/organization/chat-integrations";

export const permission: Permission = "chat:manage";

export const nav: NavEntry = { section: "organization", label: msg`Chat integrations`, icon: MessageSquare };

const PROVIDER_NAMES: Record<ChatProvider, string> = { slack: "Slack", discord: "Discord", teams: "Teams" };

const URL_EXAMPLES: Record<ChatProvider, string> = {
  slack: "https://hooks.slack.com/services/T000/B000/XXXX",
  discord: "https://discord.com/api/webhooks/000/XXXX",
  teams: "https://example.webhook.office.com/webhookb2/XXXX",
};

function IntegrationDialog({
  integration,
  open,
  onClose,
}: {
  integration: ChatIntegration | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = { provider: useId(), name: useId(), url: useId() };
  const types = useQuery({ ...noticeTypesQuery, enabled: open });
  const [provider, setProvider] = useState<ChatProvider>("slack");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [seed, setSeed] = useState<string | null>(null);
  const key = integration?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setProvider(integration?.provider ?? "slack");
    setName(integration?.name ?? "");
    setUrl("");
    setEventTypes(integration?.eventTypes ?? []);
  }
  const save = useMutation({
    mutationFn: () =>
      integration
        ? api("PATCH", `/v1/chat-integrations/${integration.id}`, {
            name: name.trim(),
            eventTypes,
            ...(url.trim() === "" ? {} : { url: url.trim() }),
          })
        : api("POST", "/v1/chat-integrations", { provider, name: name.trim(), url: url.trim(), eventTypes }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: CHAT_INTEGRATIONS_KEY });
      close();
    },
  });
  function close() {
    setSeed(null);
    save.reset();
    onClose();
  }
  const groups = (types.data?.groups ?? [])
    .map((group) => ({ ...group, types: group.types.filter((type) => type.isEligible) }))
    .filter((group) => group.types.length > 0);
  const shown = integration?.provider ?? provider;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={integration ? t`Edit chat integration` : t`New chat integration`}
      description={t`Marquekey posts the notifications you pick to a channel through its incoming webhook address.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        {!integration && (
          <Field
            label={t`Provider`}
            htmlFor={ids.provider}
            error={fieldMessageOf(save.error ?? types.error, "provider")}
          >
            <Select id={ids.provider} value={provider} onChange={(e) => setProvider(e.target.value as ChatProvider)}>
              {CHAT_PROVIDERS.map((item) => (
                <option key={item} value={item}>
                  {PROVIDER_NAMES[item]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error ?? types.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={80}
            autoComplete="off"
            placeholder={t`Sales channel`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label={t`Incoming webhook address`}
          htmlFor={ids.url}
          error={fieldMessageOf(save.error ?? types.error, "url")}
          hint={
            integration
              ? t`Leave it empty to keep the saved address. It is never shown again.`
              : t`Create it in ${PROVIDER_NAMES[shown]}. Marquekey keeps it sealed and never shows it again.`
          }
        >
          <Input
            id={ids.url}
            type="password"
            required={!integration}
            maxLength={2000}
            autoComplete="off"
            spellCheck={false}
            placeholder={URL_EXAMPLES[shown]}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <fieldset className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Notifications to send</Trans>
          </legend>
          {types.isPending && (
            <p className="text-muted-foreground text-sm">
              <Trans>Loading notifications...</Trans>
            </p>
          )}
          {groups.map((group) => (
            <div key={group.id} className="flex flex-col">
              <p className="mb-1 font-medium text-muted-foreground text-xs">{group.name}</p>
              {group.types.map((type) => (
                <Checkbox
                  key={type.type}
                  label={type.description}
                  checked={eventTypes.includes(type.type)}
                  onChange={(e) =>
                    setEventTypes((current) =>
                      e.target.checked ? [...current, type.type] : current.filter((item) => item !== type.type),
                    )
                  }
                />
              ))}
            </div>
          ))}
        </fieldset>
        <FormError error={save.error ?? types.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save integration</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function IntegrationRow({ integration, onEdit }: { integration: ChatIntegration; onEdit: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [isDeleting, setIsDeleting] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: CHAT_INTEGRATIONS_KEY });
  const toggle = useMutation({
    mutationFn: () => api("PATCH", `/v1/chat-integrations/${integration.id}`, { isEnabled: !integration.isEnabled }),
    onSuccess: refresh,
  });
  const test = useMutation({
    mutationFn: () => api<ChatTestResult>("POST", `/v1/chat-integrations/${integration.id}/test`),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/chat-integrations/${integration.id}`),
    onSuccess: async () => {
      setIsDeleting(false);
      await refresh();
    },
  });
  const actions: RowAction[] = [
    { label: t`Send a test message`, icon: Send, onSelect: () => test.mutate() },
    { label: t`Edit`, icon: Pencil, onSelect: onEdit },
    {
      label: integration.isEnabled ? t`Pause` : t`Resume`,
      icon: integration.isEnabled ? Pause : Play,
      onSelect: () => toggle.mutate(),
    },
    { label: t`Delete`, icon: Trash2, isDestructive: true, onSelect: () => setIsDeleting(true) },
  ];
  return (
    <TableRow>
      <Td className="max-w-64">
        <button type="button" onClick={onEdit} className="text-left underline-offset-4 hover:underline">
          {integration.name}
        </button>
        <span className="block break-all text-muted-foreground text-xs">{integration.urlHost}</span>
        <FormError error={toggle.error ?? test.error} />
        {test.data && (
          <Notice tone={test.data.ok ? "success" : "warning"}>
            {test.data.ok ? t`The test message arrived.` : t`The test message did not arrive.`}
          </Notice>
        )}
      </Td>
      <Td>{PROVIDER_NAMES[integration.provider]}</Td>
      <Td className="text-muted-foreground text-xs">
        {plural(integration.eventTypes.length, { one: "# notification type", other: "# notification types" })}
      </Td>
      <Td>
        {integration.errorCode ? (
          <>
            <Badge tone="destructive" hasGlyph>
              <Trans>Not delivering</Trans>
            </Badge>
            <span className="mt-1 block max-w-56 text-muted-foreground text-xs">
              {integration.errorCode === "address_not_allowed"
                ? t`The address points to a private network. Save a new address.`
                : t`The provider no longer knows this address. Save a new address or send a test.`}
            </span>
          </>
        ) : (
          <Badge tone={integration.isEnabled ? "success" : "neutral"} hasGlyph>
            {integration.isEnabled ? t`Active` : t`Paused`}
          </Badge>
        )}
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${integration.name}`} actions={actions} />
        <ConfirmDialog
          open={isDeleting}
          onClose={() => setIsDeleting(false)}
          title={t`Delete this integration?`}
          description={t`Messages stop and the saved address is removed. This cannot be undone.`}
          confirmLabel={t`Delete integration`}
          onConfirm={() => remove.mutate()}
          isPending={remove.isPending}
          error={remove.error}
        />
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const list = useInfiniteQuery(chatIntegrationsQuery(mode));
  const items = itemsOf(list.data);
  const [editing, setEditing] = useState<ChatIntegration | null | undefined>(undefined);
  return (
    <>
      <title>{t`Chat integrations`}</title>
      <PageHeader
        icon={MessageSquare}
        title={t`Chat integrations`}
        description={
          mode === "live"
            ? t`Send live notifications to Slack, Discord or Microsoft Teams.`
            : t`Send test notifications to Slack, Discord or Microsoft Teams. They carry a Test mark.`
        }
        actions={
          <Button onClick={() => setEditing(null)}>
            <Trans>New integration</Trans>
          </Button>
        }
      />
      <Table label={t`Chat integrations`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Provider</Trans>
            </Th>
            <Th>
              <Trans>Notifications</Trans>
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
            columns={5}
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={MessageSquare}
            emptyTitle={t`No chat integrations in this mode`}
            emptyDescription={t`Connect a channel to get payment, Stripe and sales notices where your team talks.`}
          />
          {items.map((integration) => (
            <IntegrationRow key={integration.id} integration={integration} onEdit={() => setEditing(integration)} />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      <IntegrationDialog
        integration={editing ?? null}
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
      />
    </>
  );
}
