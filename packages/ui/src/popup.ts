import { type CSSProperties, type RefObject, useCallback, useEffect, useLayoutEffect, useState } from "react";

const GAP = 4;

export const HIDDEN_POSITION: CSSProperties = { visibility: "hidden" };

export function usePopupPosition({
  isOpen,
  triggerRef,
  popupRef,
  side = "bottom",
  align = "start",
  fit,
}: {
  isOpen: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  popupRef: RefObject<HTMLElement | null>;
  side?: "top" | "bottom";
  align?: "start" | "end";
  fit?: "trigger-width";
}) {
  const [position, setPosition] = useState<CSSProperties>(HIDDEN_POSITION);

  useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect();
      const height = popupRef.current?.offsetHeight ?? 0;
      if (!anchor) {
        return;
      }
      const fitsBelow = anchor.bottom + GAP + height <= window.innerHeight;
      const fitsAbove = anchor.top - GAP - height >= 0;
      const opensUp = side === "top" ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove;
      setPosition({
        top: opensUp ? undefined : anchor.bottom + GAP,
        bottom: opensUp ? window.innerHeight - anchor.top + GAP : undefined,
        left: align === "end" ? undefined : anchor.left,
        right: align === "end" ? window.innerWidth - anchor.right : undefined,
        ...(fit === "trigger-width"
          ? {
              minWidth: anchor.width,
              maxWidth: Math.max(anchor.width, Math.min(480, window.innerWidth - anchor.left - 16)),
            }
          : {}),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [isOpen, side, align, fit, triggerRef, popupRef]);

  const hide = useCallback(() => setPosition(HIDDEN_POSITION), []);
  return { position, hide };
}

export function useCloseOnOutsideClick(
  isOpen: boolean,
  insideRefs: readonly RefObject<Element | null | undefined>[],
  onClose: () => void,
) {
  const [first, second] = insideRefs;
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!(first?.current?.contains(target) || second?.current?.contains(target))) {
        onClose();
      }
    };
    document.addEventListener("mousedown", closeOnOutside);
    return () => document.removeEventListener("mousedown", closeOnOutside);
  }, [isOpen, first, second, onClose]);
}
