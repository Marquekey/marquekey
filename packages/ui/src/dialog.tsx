import { Trans, useLingui } from "@lingui/react/macro";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "./button.tsx";
import { Field, Input } from "./form.tsx";

export const OVERLAY_MOTION =
  "transition-[opacity,translate] duration-200 ease-out starting:opacity-0 motion-reduce:transition-none";

export function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select")?.focus();
    }
    if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);
  return ref;
}

const DIALOG_SIZES = {
  default: { dialog: "w-[calc(100%-2rem)] max-w-md", content: "" },
  screen: { dialog: "h-[calc(100dvh-2rem)] max-h-none w-[calc(100vw-2rem)] max-w-none", content: "h-full min-h-0" },
} as const;

export function Dialog({
  open,
  onClose,
  title,
  description,
  isDismissable = true,
  size = "default",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  isDismissable?: boolean;
  size?: keyof typeof DIALOG_SIZES;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const ref = useModal(open);
  const titleId = useId();

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={open ? (event) => event.target === event.currentTarget && onClose() : undefined}
      onCancel={(event) => {
        if (event.target === event.currentTarget && !isDismissable) {
          event.preventDefault();
        }
      }}
      className={`m-auto ${DIALOG_SIZES[size].dialog} overscroll-contain rounded-2xl border bg-card p-0 text-card-foreground shadow-[0_30px_80px_-30px_rgb(0_0_0/0.45)] starting:translate-y-2 ${OVERLAY_MOTION}`}
    >
      {open && (
        <div className={`flex flex-col gap-4 p-5 ${DIALOG_SIZES[size].content}`}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id={titleId} className="text-balance font-semibold text-lg">
                {title}
              </h2>
              {description && <p className="mt-1 text-pretty text-muted-foreground text-sm">{description}</p>}
            </div>
            {isDismissable && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t`Close`}
                onClick={onClose}
                className="-mt-1 -mr-2 shrink-0 text-muted-foreground pointer-coarse:size-11"
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

export function ConfirmNameDialog({
  open,
  onClose,
  title,
  label,
  inputId,
  submitLabel,
  expected,
  onConfirm,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  label: string;
  inputId: string;
  submitLabel: string;
  expected?: string;
  onConfirm: (name: string) => void;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState("");
  const close = () => {
    setTyped("");
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={title}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm(typed);
          close();
        }}
      >
        {children}
        <Field label={label} htmlFor={inputId}>
          <Input
            id={inputId}
            name="name"
            autoComplete="off"
            spellCheck={false}
            required
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="destructive" disabled={expected !== undefined && typed !== expected}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
