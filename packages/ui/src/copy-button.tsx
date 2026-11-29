import { Trans, useLingui } from "@lingui/react/macro";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { type ComponentProps, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./button.tsx";
import { cn } from "./class-names.ts";

type CopyState = "idle" | "copied" | "failed";

export async function copyText(value: string): Promise<Exclude<CopyState, "idle">> {
  try {
    if (!navigator.clipboard) {
      return "failed";
    }
    await navigator.clipboard.writeText(value);
    return "copied";
  } catch {
    return "failed";
  }
}

function useCopyToClipboard() {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (value: string) => {
    clearTimeout(timer.current);
    const result = await copyText(value);
    setState(result);
    if (result === "copied") {
      timer.current = setTimeout(() => setState("idle"), 1500);
    }
  }, []);
  return { state, copy };
}

function CopyFailedNotice({ className = "block basis-full" }: { className?: string }) {
  return (
    <span role="alert" className={cn(className, "text-destructive text-xs")}>
      <Trans>The browser did not allow copying. Select the text and copy it.</Trans>
    </span>
  );
}

export function CopyButtonView({
  state,
  label,
  onCopy,
}: {
  state: CopyState;
  label?: string | undefined;
  onCopy: () => void;
}) {
  const { t } = useLingui();
  const copiedLabel = t`Copied`;
  const icons: Record<CopyState, ReactNode> = {
    idle: <Copy aria-hidden="true" className="size-3.5" />,
    copied: <Check aria-hidden="true" className="size-3.5 text-success" />,
    failed: <TriangleAlert aria-hidden="true" className="size-3.5 text-destructive" />,
  };

  return (
    <span className="relative inline-flex shrink-0">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={state === "copied" ? copiedLabel : (label ?? t`Copy`)}
        onClick={onCopy}
      >
        {icons[state]}
      </Button>
      <span className="sr-only" aria-live="polite">
        {state === "copied" ? copiedLabel : ""}
      </span>
      {state === "failed" && (
        <CopyFailedNotice className="absolute top-full right-0 z-10 mt-1 w-max max-w-64 rounded-md border border-destructive/40 bg-card px-2.5 py-1.5 text-left shadow-sm" />
      )}
    </span>
  );
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const { state, copy } = useCopyToClipboard();
  return <CopyButtonView state={state} label={label} onCopy={() => void copy(value)} />;
}

export function CopyTextButton({
  value,
  children,
  ...buttonProps
}: Omit<ComponentProps<typeof Button>, "onClick" | "value"> & { value: string; children?: ReactNode }) {
  const { state, copy } = useCopyToClipboard();
  return (
    <>
      <Button type="button" variant="outline" {...buttonProps} onClick={() => void copy(value)}>
        <span aria-live="polite">{state === "copied" ? <Trans>Copied</Trans> : (children ?? <Trans>Copy</Trans>)}</span>
      </Button>
      {state === "failed" && <CopyFailedNotice />}
    </>
  );
}

export function CopyField({ value, label }: { value: string; label?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-lg border bg-muted/60 py-0.5 pr-0.5 pl-3">
      <code translate="no" title={value} className="min-w-0 flex-1 select-all truncate font-mono text-xs">
        {value}
      </code>
      <CopyButton value={value} label={label} />
    </div>
  );
}
