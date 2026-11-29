import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRound, List, Pause, Play, Trash2, Webhook as WebhookIcon } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { DeliveriesDialog, ListenDeliveriesDialog } from "./webhooks.deliveries.tsx";
import { WEBHOOK_EVENTS, WEBHOOKS_KEY, type Webhook, webhooksQuery } from "./webhooks.queries.ts";

export const route = "/developers/webhooks";

export const permission: Permission = "webhooks:manage";

export const nav: NavEntry = { section: "developers", label: msg`Webhooks`, icon: WebhookIcon };

const FAMILY_ORDER = [...new Set(WEBHOOK_EVENTS.map((event) => event.split(".")[0] ?? event))];

function WebhookDialog({ webhook, open, onClose }: { webhook: Webhook | null; open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const canManage = useAllows("webhooks.create");
  const queryClient = useQueryClient();
  const urlId = useId();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [seed, setSeed] = useState<string | null>(null);
  const key = webhook?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setUrl(webhook?.url ?? "");
    setEvents(webhook?.events ?? []);
  }
  const save = useMutation({
    gcTime: 0,
    mutationFn: () =>
      webhook
        ? api<unknown>("PATCH", `/v1/webhooks/${webhook.id}`, { url: url.trim(), events })
        : api<{ signingSecret: string }>("POST", "/v1/webhooks", { url: url.trim(), events }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY }),
  });
  const close = () => {
    setSeed(null);
    save.reset();
    onClose();
  };
  const created = !webhook && save.data ? (save.data as { signingSecret: string }) : null;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={webhook ? t`Edit webhook` : t`New webhook`}
      description={t`Marquekey sends a signed POST to this address when the events you pick happen.`}
    >
      {created ? (
        <div className="flex flex-col gap-4">
          <SecretShownOnce label={t`Signing secret`} value={created.signingSecret} />
          <Button className="self-end" onClick={close}>
            <Trans>Done</Trans>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(undefined, { onSuccess: () => webhook && close() });
          }}
        >
          <Field
            label={t`Address`}
            htmlFor={urlId}
            error={fieldMessageOf(save.error, "url")}
            hint={t`An https address your server answers with 2xx.`}
          >
            <Input
              id={urlId}
              type="url"
              required
              maxLength={2000}
              autoComplete="off"
              placeholder="https://example.com/hooks/marquekey"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          <fieldset className="flex max-h-72 flex-col gap-3 overflow-y-auto">
            <legend className="mb-1 font-medium text-sm">
              <Trans>Events</Trans>
            </legend>
            {FAMILY_ORDER.map((family) => (
              <div key={family} className="flex flex-col">
                {WEBHOOK_EVENTS.filter((event) => event.startsWith(`${family}.`)).map((event) => (
                  <Checkbox
                    key={event}
                    label={
                      <code translate="no" className="font-mono text-xs">
                        {event}
                      </code>
                    }
                    checked={events.includes(event)}
                    onChange={(e) =>
                      setEvents((current) =>
                        e.target.checked ? [...current, event] : current.filter((item) => item !== event),
                      )
                    }
                  />
                ))}
              </div>
            ))}
          </fieldset>
          <FormError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" isLoading={save.isPending} disabled={!canManage || events.length === 0}>
              <Trans>Save webhook</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function WebhookRow({
  webhook,
  onEdit,
  onDeliveries,
  onRotated,
}: {
  webhook: Webhook;
  onEdit: () => void;
  onDeliveries: () => void;
  onRotated: (secret: string) => void;
}) {
  const { t } = useLingui();
  const canEdit = useAllows("webhooks.update");
  const canRetire = useAllows("webhooks.delete");
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY });
  const toggle = useMutation({
    mutationFn: () => api("PATCH", `/v1/webhooks/${webhook.id}`, { active: !webhook.active }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    gcTime: 0,
    mutationFn: () =>
      withReauth(() => api<{ signingSecret: string }>("POST", `/v1/webhooks/${webhook.id}/rotate-secret`)),
    onSuccess: async (data) => {
      await refresh();
      setIsRotating(false);
      onRotated(data.signingSecret);
    },
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/webhooks/${webhook.id}`),
    onSuccess: async () => {
      setIsDeleting(false);
      await refresh();
    },
  });
  const actions: RowAction[] = [
    { label: t`Deliveries`, icon: List, onSelect: onDeliveries },
    ...(canEdit
      ? [
          {
            label: webhook.active ? t`Pause` : t`Resume`,
            icon: webhook.active ? Pause : Play,
            onSelect: () => toggle.mutate(),
          },
        ]
      : []),
    ...(canRetire
      ? [
          { label: t`Rotate signing secret`, icon: KeyRound, onSelect: () => setIsRotating(true) },
          { label: t`Delete`, icon: Trash2, isDestructive: true, onSelect: () => setIsDeleting(true) },
        ]
      : []),
  ];
  return (
    <TableRow>
      <Td className="max-w-80 break-all">
        <button type="button" onClick={onEdit} className="text-left underline-offset-4 hover:underline">
          {webhook.url}
        </button>
        <FormError error={toggle.error} />
      </Td>
      <Td className="text-muted-foreground text-xs">
        {plural(webhook.events.length, { one: "# event", other: "# events" })}
      </Td>
      <Td>
        <Badge tone={webhook.active ? "success" : "neutral"} hasGlyph>
          {webhook.active ? t`Active` : t`Paused`}
        </Badge>
        {webhook.dualSigningUntil && (
          <span className="mt-1 block text-muted-foreground text-xs">
            <Trans>The old secret also signs for a while.</Trans>
          </span>
        )}
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${webhook.url}`} actions={actions} />
        <ConfirmDialog
          open={isRotating}
          onClose={() => setIsRotating(false)}
          title={t`Rotate the signing secret?`}
          description={t`A new secret replaces the current one. Your receiver must accept the new secret; the old one also signs for a while.`}
          confirmLabel={t`Rotate secret`}
          onConfirm={() => rotate.mutate()}
          isPending={rotate.isPending}
          error={rotate.error}
        />
        <ConfirmDialog
          open={isDeleting}
          onClose={() => setIsDeleting(false)}
          title={t`Delete this webhook?`}
          description={t`Deliveries stop and its history is removed. This cannot be undone.`}
          confirmLabel={t`Delete webhook`}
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
  const canManage = useAllows("webhooks.create");
  const webhooks = useInfiniteQuery(webhooksQuery(mode));
  const items = itemsOf(webhooks.data);
  const [editing, setEditing] = useState<Webhook | null | undefined>(undefined);
  const [viewing, setViewing] = useState<Webhook | null>(null);
  const [rotated, setRotated] = useState<string | null>(null);
  const [isViewingCli, setIsViewingCli] = useState(false);
  return (
    <>
      <title>{t`Webhooks`}</title>
      <PageHeader
        icon={WebhookIcon}
        title={t`Webhooks`}
        description={
          mode === "live"
            ? t`Live webhooks receive events from live data.`
            : t`Test webhooks receive events from test data only.`
        }
        actions={
          <>
            {mode !== "live" && (
              <Button variant="outline" onClick={() => setIsViewingCli(true)}>
                <Trans>CLI deliveries</Trans>
              </Button>
            )}
            {canManage && (
              <Button onClick={() => setEditing(null)}>
                <Trans>New webhook</Trans>
              </Button>
            )}
          </>
        }
      />
      <Table label={t`Webhooks`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Address</Trans>
            </Th>
            <Th>
              <Trans>Events</Trans>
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
            isLoading={webhooks.isPending}
            error={webhooks.error}
            isEmpty={items.length === 0}
            emptyIcon={WebhookIcon}
            emptyTitle={t`No webhooks in this mode`}
            emptyDescription={t`Add one to get license and activation events on your server.`}
          />
          {items.map((webhook) => (
            <WebhookRow
              key={webhook.id}
              webhook={webhook}
              onEdit={() => setEditing(webhook)}
              onDeliveries={() => setViewing(webhook)}
              onRotated={setRotated}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={webhooks} />
      <WebhookDialog webhook={editing ?? null} open={editing !== undefined} onClose={() => setEditing(undefined)} />
      <DeliveriesDialog webhook={viewing} onClose={() => setViewing(null)} />
      <ListenDeliveriesDialog open={isViewingCli} onClose={() => setIsViewingCli(false)} />
      <Dialog
        open={rotated !== null}
        onClose={() => setRotated(null)}
        title={t`New signing secret`}
        description={t`The old secret keeps signing for a short time so you can switch without losing deliveries.`}
      >
        <div className="flex flex-col gap-4">
          <SecretShownOnce label={t`Signing secret`} value={rotated ?? ""} />
          <Button className="self-end" onClick={() => setRotated(null)}>
            <Trans>Done</Trans>
          </Button>
        </div>
      </Dialog>
    </>
  );
}
