import { cn } from "./class-names.ts";

export function Meter({ value, label, className }: { value: number; label: string; className?: string }) {
  let tone = "bg-primary";
  if (value >= 70) {
    tone = "bg-warning";
  }
  if (value >= 85) {
    tone = "bg-destructive";
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: the native meter element cannot take the theme tokens in every browser.
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(value, 100)}
      aria-valuetext={`${value}%`}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div className={cn("h-full rounded-full", tone)} style={{ width: `${Math.min(value, 100)}%` }} />
    </div>
  );
}
