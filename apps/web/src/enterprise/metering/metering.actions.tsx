import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Radio, Textarea } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { useCan, useOwnsRecord } from "../../infra/can.ts";
import { LICENSES_KEY, type UsagePeriod } from "../../licenses/licenses.queries.ts";
import { useMeteringLocked } from "./metering.price.tsx";

const EDITABLE = new Set(["open", "closing"]);

function useChange(period: UsagePeriod, onDone: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (call: { method: "POST" | "DELETE"; path: string; body?: unknown }) =>
      api(
        call.method,
        `/v1/usage/periods/${period.id}/${call.path}`,
        call.body,
        call.method === "POST" ? undefined : { "idempotency-key": crypto.randomUUID() },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: LICENSES_KEY });
      onDone();
    },
  });
}

function OverrideDialog({ period, onClose }: { period: UsagePeriod; onClose: () => void }) {
  const { t } = useLingui();
  const ids = { value: useId(), reason: useId() };
  const [value, setValue] = useState(String(period.overrideValue ?? period.observedMax));
  const [reason, setReason] = useState("");
  const save = useChange(period, onClose);
  const isValid = value.trim() !== "" && Number(value) >= 0 && reason.trim() !== "";
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Override the usage`}
      description={t`The period is billed with this value instead of the observed peak. The observed value stays visible.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({ method: "POST", path: "override", body: { value: Number(value), reason: reason.trim() } });
        }}
      >
        <Field label={t`Units to bill`} htmlFor={ids.value}>
          <Input
            id={ids.value}
            type="number"
            min={0}
            inputMode="decimal"
            required
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <Field
          label={t`Reason`}
          htmlFor={ids.reason}
          error={fieldMessageOf(save.error, "reason")}
          hint={t`It is saved with the event and shown to your team.`}
        >
          <Textarea
            id={ids.reason}
            required
            maxLength={500}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={!isValid}>
            <Trans>Save override</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResolveDialog({ period, onClose }: { period: UsagePeriod; onClose: () => void }) {
  const { t } = useLingui();
  const ids = { value: useId(), reason: useId() };
  const [resolution, setResolution] = useState<"keep" | "override">("keep");
  const [value, setValue] = useState(String(period.observedMax));
  const [reason, setReason] = useState("");
  const save = useChange(period, onClose);
  const canOverride = EDITABLE.has(period.status);
  const isValid = reason.trim() !== "" && (resolution === "keep" || (value.trim() !== "" && Number(value) >= 0));
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Resolve the dispute`}
      description={
        <>
          <Trans>The customer wrote:</Trans> <q translate="no">{period.disputeMessage}</q>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({
            method: "POST",
            path: "resolve-dispute",
            body: {
              resolution,
              ...(resolution === "override" ? { value: Number(value) } : {}),
              reason: reason.trim(),
            },
          });
        }}
      >
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Outcome</Trans>
          </legend>
          <Radio
            name="resolution"
            label={t`Keep the observed usage`}
            checked={resolution === "keep"}
            onChange={() => setResolution("keep")}
          />
          <Radio
            name="resolution"
            label={t`Bill a different value`}
            disabled={!canOverride}
            checked={resolution === "override"}
            onChange={() => setResolution("override")}
          />
        </fieldset>
        {resolution === "override" && (
          <Field label={t`Units to bill`} htmlFor={ids.value}>
            <Input
              id={ids.value}
              type="number"
              min={0}
              inputMode="decimal"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </Field>
        )}
        <Field
          label={t`Resolution`}
          htmlFor={ids.reason}
          error={fieldMessageOf(save.error, "reason")}
          hint={t`What you decided and why. It stays with the period.`}
        >
          <Textarea
            id={ids.reason}
            required
            maxLength={500}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={!isValid}>
            <Trans>Resolve dispute</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type Open = "override" | "resolve" | "remove" | null;

export function PeriodActions({
  period,
  productId,
  resellerId,
}: {
  period: UsagePeriod;
  productId: string;
  resellerId: string | null;
}) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(resellerId);
  const canOperate = useCan("licenses:operate", "write", "mode", productId) && isOwned;
  const isLocked = useMeteringLocked();
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const remove = useChange(period, close);
  const retry = useChange(period, () => undefined);
  const isOpenDispute = period.disputedAt !== null && period.disputeResolvedAt === null;
  const isEditable = EDITABLE.has(period.status);
  if (!canOperate) {
    return null;
  }
  if (isLocked) {
    return (
      <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <Lock aria-hidden="true" className="size-3.5" />
        <Trans>Overrides, disputes and billing need a license with usage metering.</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {isEditable && (
        <Button variant="outline" size="sm" onClick={() => setOpen("override")}>
          {period.overrideValue === null ? <Trans>Override usage</Trans> : <Trans>Change override</Trans>}
        </Button>
      )}
      {isEditable && period.overrideValue !== null && (
        <Button variant="ghost" size="sm" onClick={() => setOpen("remove")}>
          <Trans>Remove override</Trans>
        </Button>
      )}
      {isOpenDispute && (
        <Button size="sm" onClick={() => setOpen("resolve")}>
          <Trans>Resolve dispute</Trans>
        </Button>
      )}
      {period.status === "failed" && (
        <Button size="sm" isLoading={retry.isPending} onClick={() => retry.mutate({ method: "POST", path: "retry" })}>
          <Trans>Retry billing</Trans>
        </Button>
      )}
      <FormError error={retry.error} />
      {open === "override" && <OverrideDialog period={period} onClose={close} />}
      {open === "resolve" && <ResolveDialog period={period} onClose={close} />}
      <ConfirmDialog
        open={open === "remove"}
        onClose={close}
        title={t`Remove the override?`}
        description={t`The period goes back to the observed usage.`}
        confirmLabel={t`Remove override`}
        isPending={remove.isPending}
        error={remove.error}
        onConfirm={() => remove.mutate({ method: "DELETE", path: "override" })}
      />
    </div>
  );
}
