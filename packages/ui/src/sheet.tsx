import { useLingui } from "@lingui/react/macro";
import { X } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Button } from "./button.tsx";
import { OVERLAY_MOTION, useModal } from "./dialog.tsx";

export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useLingui();
  const ref = useModal(open);
  const titleId = useId();

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={open ? (event) => event.target === event.currentTarget && onClose() : undefined}
      className={`m-0 ml-auto h-dvh max-h-dvh w-full max-w-xl border-l bg-card p-0 text-card-foreground shadow-2xl starting:translate-x-4 ${OVERLAY_MOTION}`}
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex items-start justify-between gap-4 border-b px-6 py-4">
            <div className="min-w-0">
              <h2 id={titleId} className="text-balance break-all font-semibold text-lg">
                {title}
              </h2>
              {description && <p className="mt-1 text-pretty text-muted-foreground text-sm">{description}</p>}
            </div>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={t`Close`}
              onClick={onClose}
              className="-mt-2 -mr-3 shrink-0 text-muted-foreground"
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t px-6 py-4">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
