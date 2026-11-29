import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { api } from "../../infra/api.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { type ProductRoot, type ProductRoots, ROTATION_KEY, type RootAdoption } from "./rotation.queries.ts";

type Adoption = RootAdoption["roots"][number] | undefined;

function useRootAction(productId: string, root: ProductRoot, action: "promote" | "retire", onClose: () => void) {
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      withReauth(() => api("POST", `/v1/products/${productId}/roots/${root.id}/${action}`, body)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ROTATION_KEY });
      onClose();
    },
  });
}

export function chainPromoteBody(
  issuers: ProductRoots["issuers"],
  certificates: Record<string, string>,
  adoption: Adoption,
) {
  return {
    force: adoption?.isReached !== true,
    certificates: issuers.map(({ kid }) => ({ kid, certificate: certificates[kid]?.trim() ?? "" })),
  };
}

function ChainPromote({
  promote,
  issuers,
  adoption,
  onClose,
}: {
  promote: ReturnType<typeof useRootAction>;
  issuers: ProductRoots["issuers"];
  adoption: Adoption;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [certificates, setCertificates] = useState<Record<string, string>>({});
  const isLow = adoption?.isReached !== true;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    promote.mutate(chainPromoteBody(issuers, certificates, adoption));
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Promote root`}
      description={t`Sign each issuer with the new root in the root app and paste its certificate.`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {issuers.map(({ kid }, index) => (
          <Field
            key={kid}
            label={kid}
            htmlFor={kid}
            error={fieldMessageOf(promote.error, `certificates.${index}.certificate`)}
          >
            <Textarea
              id={kid}
              name={kid}
              rows={3}
              translate="no"
              autoComplete="off"
              spellCheck={false}
              required
              value={certificates[kid] ?? ""}
              onChange={(event) => setCertificates((all) => ({ ...all, [kid]: event.target.value }))}
            />
          </Field>
        ))}
        {isLow && (
          <Notice tone="warning">
            <Trans>
              Adoption is below the goal. Promoting now cuts no one off: older versions keep the old root until you
              retire it.
            </Trans>
          </Notice>
        )}
        <FormError error={promote.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={promote.isPending}>
            {isLow ? <Trans>Promote anyway</Trans> : <Trans>Promote root</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function PromoteDialog({
  productId,
  root,
  issuers,
  adoption,
  onClose,
}: {
  productId: string;
  root: ProductRoot;
  issuers: ProductRoots["issuers"];
  adoption: Adoption;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const promote = useRootAction(productId, root, "promote", onClose);
  if (issuers.length > 0) {
    return <ChainPromote promote={promote} issuers={issuers} adoption={adoption} onClose={onClose} />;
  }
  const isLow = adoption?.isReached !== true;
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={t`Promote root`}
      description={
        isLow
          ? t`Adoption is below the goal. Promoting now cuts no one off: older versions keep the old root until you retire it.`
          : t`Every issuer gets a certificate of the new root. Older versions keep the old one.`
      }
      confirmLabel={isLow ? t`Promote anyway` : t`Promote root`}
      onConfirm={() => promote.mutate({ force: isLow })}
      isPending={promote.isPending}
      error={promote.error}
    />
  );
}

export function RetireDialog({
  productId,
  root,
  adoption,
  brandsToResign,
  onClose,
}: {
  productId: string;
  root: ProductRoot;
  adoption: Adoption;
  brandsToResign: number;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const retire = useRootAction(productId, root, "retire", onClose);
  const isLow = adoption?.isReached !== true;
  const left = adoption?.left ?? 0;
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={t`Retire old root`}
      description={
        <span className="flex flex-col gap-2">
          <span>
            <Trans>
              {left} activations still run an older version. They keep their document until it ends and then need the
              new version of your app.
            </Trans>
          </span>
          {brandsToResign > 0 && (
            <Notice tone="warning">
              <Trans>{brandsToResign} signed brands still use a certificate of this root.</Trans>
            </Notice>
          )}
        </span>
      }
      confirmLabel={isLow ? t`Retire anyway` : t`Retire old root`}
      onConfirm={() => retire.mutate({ force: isLow })}
      isPending={retire.isPending}
      error={retire.error}
    />
  );
}
