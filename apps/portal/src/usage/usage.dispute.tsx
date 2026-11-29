import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Textarea } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { usageQuery } from "../infra/queries.ts";
import type { PortalUsage, PortalUsagePeriod } from "../infra/types.ts";

const MAX_LENGTH = 2000;

export function DisputeButton({ licenseId, period }: { licenseId: string; period: PortalUsagePeriod }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const field = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [message, setMessage] = useState("");
  const send = useMutation({
    gcTime: 0,
    mutationFn: () =>
      api<PortalUsage>("POST", `/v1/portal/usage-periods/${encodeURIComponent(period.id)}/dispute`, {
        message: message.trim(),
      }),
    onSuccess: (usage) => {
      queryClient.setQueryData(usageQuery(licenseId).queryKey, usage);
      setIsOpen(false);
      setMessage("");
    },
  });
  return (
    <>
      <div>
        <Button variant="outline" size="sm" onClick={() => setIsOpen(true)}>
          <Trans>Report a problem with this usage</Trans>
        </Button>
      </div>
      <Dialog
        open={isOpen}
        onClose={() => setIsOpen(false)}
        title={t`Report a problem with this usage`}
        description={t`Tell your provider what looks wrong. They will review the period and answer you.`}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            send.mutate();
          }}
        >
          <Field
            label={t`What looks wrong?`}
            htmlFor={field}
            error={fieldMessageOf(send.error, "message")}
            hint={t`${message.length} of ${MAX_LENGTH} characters`}
          >
            <Textarea
              id={field}
              required
              rows={4}
              maxLength={MAX_LENGTH}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
          </Field>
          <FormError error={send.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" isLoading={send.isPending} disabled={message.trim() === ""}>
              <Trans>Send</Trans>
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
