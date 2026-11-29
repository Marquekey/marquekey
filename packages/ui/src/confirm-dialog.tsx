import { Trans } from "@lingui/react/macro";
import { type ComponentProps, type ReactNode, useState } from "react";
import { Button } from "./button.tsx";
import { Dialog } from "./dialog.tsx";
import { FormError } from "./form.tsx";

export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  confirmVariant = "destructive",
  onConfirm,
  isPending,
  error,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  confirmVariant?: ComponentProps<typeof Button>["variant"];
  onConfirm: () => void;
  isPending?: boolean;
  error?: unknown;
}) {
  const closesOnConfirm = isPending === undefined;
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      <FormError error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="button"
          variant={confirmVariant}
          isLoading={isPending}
          onClick={() => {
            onConfirm();
            if (closesOnConfirm) {
              onClose();
            }
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

export function ConfirmButton({
  children,
  title,
  description,
  confirmLabel,
  confirmVariant,
  onConfirm,
  ...buttonProps
}: Omit<ComponentProps<typeof Button>, "onClick" | "title"> & {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  confirmVariant?: ComponentProps<typeof Button>["variant"];
  onConfirm: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button type="button" {...buttonProps} onClick={() => setIsOpen(true)}>
        {children}
      </Button>
      <ConfirmDialog
        open={isOpen}
        onClose={() => setIsOpen(false)}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        confirmVariant={confirmVariant}
        onConfirm={onConfirm}
      />
    </>
  );
}
