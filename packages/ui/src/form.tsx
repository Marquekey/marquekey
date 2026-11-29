import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown } from "lucide-react";
import {
  cloneElement,
  type InputHTMLAttributes,
  isValidElement,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ApiError, fieldMessageOf } from "./api-error.ts";
import { FOCUS_RING } from "./button.tsx";
import { cn } from "./class-names.ts";

const CONTROL = `w-full rounded-lg border border-input/70 bg-card px-3 text-sm transition-colors hover:border-input placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive ${FOCUS_RING} focus-visible:ring-offset-1`;

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(CONTROL, "h-9 pointer-coarse:h-11", className)} {...props} />;
}

export function SuggestInput({
  suggestions,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "list"> & { suggestions: readonly string[] }) {
  const listId = useId();
  return (
    <div className="relative">
      <input
        list={listId}
        className={cn(
          CONTROL,
          "h-9 pointer-coarse:h-11 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0",
          className,
        )}
        {...props}
      />
      {!props.disabled && (
        <ChevronDown
          aria-hidden="true"
          className="-translate-y-1/2 pointer-events-none absolute top-1/2 right-3 size-4 text-muted-foreground"
        />
      )}
      <datalist id={listId}>
        {suggestions.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>
    </div>
  );
}

export function Textarea({
  className,
  isCode = false,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { isCode?: boolean }) {
  return (
    <textarea
      spellCheck={isCode ? false : undefined}
      className={cn(CONTROL, "min-h-24 py-2", isCode && "font-mono text-xs", className)}
      {...props}
    />
  );
}

const shownFieldErrors = new Map<Element | null, Map<string, number>>();
const fieldErrorListeners = new Set<() => void>();

function subscribeFieldErrors(listener: () => void) {
  fieldErrorListeners.add(listener);
  return () => {
    fieldErrorListeners.delete(listener);
  };
}

function notifyFieldErrors() {
  for (const listener of fieldErrorListeners) {
    listener();
  }
}

function countFieldError(form: Element | null, message: string, step: 1 | -1) {
  const counts = shownFieldErrors.get(form) ?? new Map<string, number>();
  const count = (counts.get(message) ?? 0) + step;
  if (count > 0) {
    counts.set(message, count);
  } else {
    counts.delete(message);
  }
  if (counts.size > 0) {
    shownFieldErrors.set(form, counts);
  } else {
    shownFieldErrors.delete(form);
  }
  notifyFieldErrors();
}

export function markFieldErrorShown(message: string, form: Element | null = null): () => void {
  countFieldError(form, message, 1);
  return () => countFieldError(form, message, -1);
}

function useShownFieldError(container: RefObject<HTMLElement | null>, message: string | undefined) {
  useLayoutEffect(() => {
    const element = container.current;
    if (!message || !element || element.closest("[hidden]")) {
      return;
    }
    return markFieldErrorShown(message, element.closest("form"));
  }, [container, message]);
}

function useIsShownInField(form: Element | null, message: string | undefined) {
  const isShown = () => message !== undefined && (shownFieldErrors.get(form)?.has(message) ?? false);
  return useSyncExternalStore(subscribeFieldErrors, isShown, isShown);
}

interface ControlProps {
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  const hintId = `${htmlFor}-hint`;
  const errorId = `${htmlFor}-error`;
  const hasError = Boolean(error);
  const container = useRef<HTMLDivElement>(null);
  useShownFieldError(container, typeof error === "string" ? error : undefined);
  useEffect(() => {
    const target = document.getElementById(htmlFor);
    const active = document.activeElement;
    if (!hasError || !target || active === target) {
      return;
    }
    const isEditing =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement;
    const isOnInvalidField = isEditing && active.getAttribute("aria-invalid") === "true";
    const isEditingElsewhere = isEditing && (active.form === null || active.form !== target.closest("form"));
    if (!isOnInvalidField && !isEditingElsewhere) {
      target.focus();
    }
  }, [hasError, htmlFor]);
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ");
  return (
    <div ref={container} className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="font-medium text-sm">
        {label}
      </label>
      {isValidElement<ControlProps>(children) && describedBy
        ? cloneElement(children, { "aria-describedby": describedBy, ...(error ? { "aria-invalid": true } : {}) })
        : children}
      {error && (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

const CHOICE_LABEL =
  "inline-flex min-h-8 cursor-pointer items-center gap-2 text-sm pointer-coarse:min-h-11 has-disabled:cursor-not-allowed has-disabled:opacity-50";

const CHOICE_INPUT = `size-4 shrink-0 cursor-[inherit] accent-primary ${FOCUS_RING} focus-visible:ring-offset-1`;

export function Checkbox({
  label,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode }) {
  return (
    <label className={cn(CHOICE_LABEL, className)}>
      <input type="checkbox" className={cn(CHOICE_INPUT, "rounded-sm")} {...props} />
      <span>{label}</span>
    </label>
  );
}

export function Radio({
  label,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode }) {
  return (
    <label className={cn(CHOICE_LABEL, className)}>
      <input type="radio" className={cn(CHOICE_INPUT, "rounded-full")} {...props} />
      <span>{label}</span>
    </label>
  );
}

function messageOf(
  error: unknown,
  networkMessage: string,
  waitMessage: (seconds: number) => string,
  statusMessage: (status: number) => string,
) {
  if (error instanceof ApiError && error.code === "network_error") {
    return networkMessage;
  }
  if (error instanceof ApiError && error.code === "rate_limited" && error.retryAfterSeconds !== undefined) {
    return `${error.message} ${waitMessage(error.retryAfterSeconds)}`;
  }
  if (error instanceof ApiError && error.hasNoText) {
    return statusMessage(error.status);
  }
  return error instanceof Error ? error.message : String(error);
}

export function useErrorMessage() {
  const { t } = useLingui();
  return (error: unknown) =>
    messageOf(
      error,
      t`Could not reach the server. Check your connection and try again.`,
      (seconds) => {
        if (seconds < 60) {
          return t`Try again in ${plural(seconds, { one: "# second", other: "# seconds" })}.`;
        }
        const minutes = Math.ceil(seconds / 60);
        return t`Try again in ${plural(minutes, { one: "# minute", other: "# minutes" })}.`;
      },
      (status) => t`Request failed with status ${status}`,
    );
}

function fieldMessageIn(error: unknown) {
  const setting = error instanceof ApiError ? error.problem.setting : undefined;
  return typeof setting === "string" ? fieldMessageOf(error, setting) : undefined;
}

export function FormError({ error }: { error: unknown }) {
  const errorMessage = useErrorMessage();
  const alert = useRef<HTMLParagraphElement>(null);
  const [form, setForm] = useState<Element | null>(null);
  const isShown = Boolean(error) && !(error instanceof Error && error.name === "AbortError");
  useLayoutEffect(() => {
    setForm(isShown ? (alert.current?.closest("form") ?? null) : null);
  }, [isShown]);
  const isShownInField = useIsShownInField(form, fieldMessageIn(error));
  if (!isShown) {
    return null;
  }
  return (
    <p ref={alert} role="alert" hidden={isShownInField} className="text-destructive text-sm">
      {isShownInField ? null : errorMessage(error)}
    </p>
  );
}

const NOTICE_TONES = {
  success: "border-success/40 bg-success/8",
  info: "border-border bg-muted",
  warning: "border-warning/40 bg-warning/8",
} as const;

export function Notice({ tone = "success", children }: { tone?: keyof typeof NOTICE_TONES; children: ReactNode }) {
  return (
    <p role="status" className={cn("rounded-lg border px-3.5 py-2.5 text-foreground text-sm", NOTICE_TONES[tone])}>
      {children}
    </p>
  );
}
