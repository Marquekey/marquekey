import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Ban, KeyRound, Link2, Mail, Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useCan, useOwnsRecord } from "../infra/can.ts";
import { useMode } from "../infra/mode.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import {
  LICENSES_KEY,
  type LicenseDeleteBlocker,
  type LicenseDetail,
  type LicenseKeySecret,
} from "./licenses.queries.ts";

type Dialogs = "suspend" | "revoke" | "delete" | "rotate" | "send" | "link" | null;

interface ActivationLink {
  url: string;
  code: string;
  expiresAt: string;
}

export function LicenseActions({ license }: { license: LicenseDetail }) {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [mode] = useMode();
  const isOwned = useOwnsRecord(license.resellerId);
  const canManage = useCan("licenses:manage", "write", "mode", license.productId) && isOwned;
  const canOperate = useCan("licenses:operate", "write", "mode", license.productId) && isOwned;
  const [open, setOpen] = useState<Dialogs>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: LICENSES_KEY });
  const close = () => {
    setOpen(null);
    revoke.reset();
    toggle.reset();
    remove.reset();
    rotate.reset();
    send.reset();
    link.reset();
  };
  const toggle = useMutation({
    mutationFn: () =>
      api("POST", `/v1/licenses/${license.id}/${license.status === "suspended" ? "resume" : "suspend"}`),
    onSuccess: async () => {
      await refresh();
      close();
    },
  });
  const revoke = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/licenses/${license.id}/revoke`)),
    onSuccess: async () => {
      await refresh();
      close();
    },
  });
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/licenses/${license.id}`)),
    onSuccess: async () => {
      await refresh();
      await navigate({ to: "/licenses" });
    },
  });
  const rotate = useMutation({
    gcTime: 0,
    mutationFn: () => withReauth(() => api<LicenseKeySecret>("POST", `/v1/licenses/${license.id}/rotate-key`)),
    onSuccess: refresh,
  });
  const send = useMutation({
    mutationFn: () => api<{ sentTo: string[] }>("POST", `/v1/licenses/${license.id}/send-key`),
    onSuccess: refresh,
  });
  const link = useMutation({
    gcTime: 0,
    mutationFn: () => api<ActivationLink>("POST", `/v1/licenses/${license.id}/activation-links`),
  });
  const deleteBlockedReason = () => {
    if (license.deleteBlockedBy.includes("activations")) {
      return t`This license was activated, so it cannot be deleted. Revoke it instead.`;
    }
    const heldBy: Record<Exclude<LicenseDeleteBlocker, "activations">, string> = {
      orders: t`orders`,
      subscriptions: t`subscriptions`,
      trials: t`a trial`,
      usage: t`usage periods`,
      downloads: t`downloads`,
      simulator_runs: t`simulator runs`,
    };
    const heldList = new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(
      license.deleteBlockedBy.flatMap((kind) => (kind === "activations" ? [] : [heldBy[kind]])),
    );
    return t`This license has ${heldList}, so it cannot be deleted. Revoke it instead to keep its history.`;
  };
  const actions: RowAction[] = [
    ...(canOperate && license.status === "active"
      ? [{ label: t`Create activation link`, icon: Link2, onSelect: () => setOpen("link") }]
      : []),
    ...(canOperate
      ? [
          { label: t`Rotate key`, icon: KeyRound, onSelect: () => setOpen("rotate") },
          { label: t`Rotate and email key`, icon: Mail, onSelect: () => setOpen("send") },
        ]
      : []),
    ...(canManage && license.status !== "revoked"
      ? [{ label: t`Revoke`, icon: Ban, isDestructive: true, onSelect: () => setOpen("revoke") }]
      : []),
    ...(canManage
      ? [
          {
            label: t`Delete`,
            icon: Trash2,
            isDestructive: true,
            onSelect: () => setOpen("delete"),
            ...(license.deletable ? {} : { disabledReason: deleteBlockedReason() }),
          },
        ]
      : []),
  ];
  return (
    <>
      {canManage && license.status !== "revoked" && (
        <Button
          variant="outline"
          isLoading={toggle.isPending}
          onClick={() => (license.status === "active" && mode === "live" ? setOpen("suspend") : toggle.mutate())}
        >
          {license.status === "suspended" ? (
            <>
              <Play aria-hidden="true" />
              <Trans>Resume</Trans>
            </>
          ) : (
            <>
              <Pause aria-hidden="true" />
              <Trans>Suspend</Trans>
            </>
          )}
        </Button>
      )}
      {actions.length > 0 && <RowActions label={t`More license actions`} actions={actions} />}
      {open !== "suspend" && toggle.error && <FormError error={toggle.error} />}
      <ConfirmDialog
        open={open === "suspend"}
        onClose={close}
        title={t`Suspend this live license?`}
        description={t`Instances stop working once their current document expires. You can resume the license later.`}
        confirmLabel={t`Suspend license`}
        onConfirm={() => toggle.mutate()}
        isPending={toggle.isPending}
        error={toggle.error}
      />
      <ConfirmDialog
        open={open === "revoke"}
        onClose={close}
        title={t`Revoke this license?`}
        description={t`Revoking is permanent. Instances stop working once their current document expires, and every activation is deactivated.`}
        confirmLabel={t`Revoke license`}
        onConfirm={() => revoke.mutate()}
        isPending={revoke.isPending}
        error={revoke.error}
      />
      <ConfirmDialog
        open={open === "delete"}
        onClose={close}
        title={t`Delete this license?`}
        description={t`This license was never activated, so it can be deleted. Its key stops working and this cannot be undone.`}
        confirmLabel={t`Delete license`}
        onConfirm={() => remove.mutate()}
        isPending={remove.isPending}
        error={remove.error}
      />
      <Dialog
        open={open === "rotate"}
        onClose={close}
        title={t`Rotate the license key`}
        description={t`A new key replaces the old one. Instances already activated keep working; new activations need the new key.`}
      >
        {rotate.data ? (
          <div className="flex flex-col gap-4">
            <SecretShownOnce label={t`New license key`} value={rotate.data.licenseKey} />
            <Button className="self-end" onClick={close}>
              <Trans>Done</Trans>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <FormError error={rotate.error} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>
                <Trans>Cancel</Trans>
              </Button>
              <Button isLoading={rotate.isPending} onClick={() => rotate.mutate()}>
                <Trans>Rotate key</Trans>
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      <Dialog
        open={open === "link"}
        onClose={close}
        title={t`Create an activation link`}
        description={t`A single use link and code that activate one machine without the license key.`}
      >
        {link.data ? (
          <div className="flex flex-col gap-4">
            <SecretShownOnce
              label={t`Activation link`}
              value={link.data.url}
              description={
                <Trans>
                  Send it to the person at the machine. It is shown only once and works until{" "}
                  {formatDateTime(link.data.expiresAt)}.
                </Trans>
              }
            />
            <SecretShownOnce
              label={t`Code to type on the license screen`}
              value={link.data.code}
              description={<Trans>The same activation, for a machine that cannot open the link.</Trans>}
            />
            <Button className="self-end" onClick={close}>
              <Trans>Done</Trans>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <FormError error={link.error} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>
                <Trans>Cancel</Trans>
              </Button>
              <Button isLoading={link.isPending} onClick={() => link.mutate()}>
                <Trans>Create link</Trans>
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      <SendKeyDialog open={open === "send"} onClose={close} send={send} productId={license.productId} />
    </>
  );
}

export function SendKeyDialog({
  open,
  onClose,
  send,
  productId,
}: {
  productId: string;
  open: boolean;
  onClose: () => void;
  send: { data?: { sentTo: string[] }; error: unknown; isPending: boolean; mutate: () => void };
}) {
  const { t } = useLingui();
  const canOperate = useCan("licenses:operate", "write", "mode", productId);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t`Rotate and email the key`}
      description={t`Creates a new key and emails it to every contact of the customer. The previous key stops activating new instances; instances already activated keep working.`}
    >
      <div className="flex flex-col gap-4">
        {send.data && (
          <Notice>
            <Trans>Sent to {send.data.sentTo.join(", ")}.</Trans>
          </Notice>
        )}
        <FormError error={send.error} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {send.data ? <Trans>Close</Trans> : <Trans>Cancel</Trans>}
          </Button>
          {!send.data && canOperate && (
            <Button variant="destructive" isLoading={send.isPending} onClick={() => send.mutate()}>
              <Trans>Rotate and send key</Trans>
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
