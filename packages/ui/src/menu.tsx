import { cva, type VariantProps } from "class-variance-authority";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "./class-names.ts";
import { HIDDEN_POSITION, useCloseOnOutsideClick, usePopupPosition } from "./popup.ts";

const ITEM_SELECTOR = '[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])';

const STEP: Record<string, (index: number, count: number) => number> = {
  ArrowDown: (index, count) => (index + 1) % count,
  ArrowUp: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

export function menuKeyAction(key: string): "close" | "dismiss" | "step" | null {
  if (key === "Escape") {
    return "close";
  }
  if (key === "Tab") {
    return "dismiss";
  }
  return STEP[key] ? "step" : null;
}

interface MenuTriggerProps {
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
}

export function Menu({
  trigger,
  children,
  align = "start",
  side = "bottom",
  className,
}: {
  trigger: (props: { isOpen: boolean; toggle: () => void; triggerProps: MenuTriggerProps }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  className?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const outsideRefs = [triggerRef, menuRef];

  const { position, hide } = usePopupPosition({ isOpen, triggerRef, popupRef: menuRef, side, align });

  useEffect(() => {
    const menu = menuRef.current;
    if (!(isOpen && menu) || position === HIDDEN_POSITION || menu.contains(document.activeElement)) {
      return;
    }
    menu.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus();
  }, [isOpen, position]);

  const dismiss = useCallback(() => {
    setIsOpen(false);
    hide();
  }, [hide]);
  useCloseOnOutsideClick(isOpen, outsideRefs, dismiss);
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isOpen, dismiss]);

  const close = () => {
    dismiss();
    triggerRef.current?.querySelector<HTMLElement>("button, a[href], [tabindex]")?.focus();
  };

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const action = menuKeyAction(event.key);
    if (action === "close") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (action === "dismiss") {
      dismiss();
      return;
    }
    const step = STEP[event.key];
    if (action !== "step" || !step) {
      return;
    }
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
    const current = items.indexOf(document.activeElement as HTMLElement);
    items[step(current, items.length)]?.focus();
  };

  const triggerProps: MenuTriggerProps = {
    "aria-haspopup": "menu",
    "aria-expanded": isOpen,
    "aria-controls": isOpen ? menuId : undefined,
  };

  return (
    <div ref={triggerRef} className="relative">
      {trigger({ isOpen, toggle: () => (isOpen ? close() : setIsOpen(true)), triggerProps })}
      {isOpen &&
        triggerRef.current &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            tabIndex={-1}
            onKeyDown={navigate}
            style={position}
            className={cn(
              "fixed z-[60] min-w-56 rounded-xl border bg-card p-1 text-card-foreground shadow-[0_18px_40px_-20px_rgb(0_0_0/0.35)]",
              className,
            )}
          >
            {children(close)}
          </div>,
          triggerRef.current.closest("dialog") ?? document.body,
        )}
    </div>
  );
}

export function MenuSeparator() {
  return <hr className="-mx-1 my-1 h-px border-0 bg-border" />;
}

export const menuItemVariants = cva(
  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 pointer-coarse:py-2.5 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      tone: {
        default: "",
        destructive: "text-destructive hover:text-destructive focus-visible:text-destructive",
      },
    },
    defaultVariants: { tone: "default" },
  },
);

export function MenuItem({
  className,
  tone,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof menuItemVariants>) {
  return <button type="button" role="menuitem" className={cn(menuItemVariants({ tone, className }))} {...props} />;
}
