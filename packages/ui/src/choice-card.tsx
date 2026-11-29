import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { FOCUS_RING } from "./button.tsx";
import { cn } from "./class-names.ts";

export function ChoiceCard({
  selected,
  onSelect,
  disabled,
  media,
  title,
  description,
  aside,
  className,
}: {
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
  media?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      disabled={disabled}
      className={cn(
        "relative flex h-full w-full items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent/60 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-card",
        FOCUS_RING,
        selected && "border-primary ring-1 ring-primary",
        className,
      )}
    >
      {media}
      <span className={cn("min-w-0 flex-1", !description && "self-center")}>
        <span className="block font-medium text-sm">{title}</span>
        {description && <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>}
      </span>
      {aside}
      {selected && (
        <span className="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check aria-hidden="true" className="size-3" />
        </span>
      )}
    </button>
  );
}
