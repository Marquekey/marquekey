import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./class-names.ts";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  isCompact = false,
  isPageTitle = false,
}: {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  isCompact?: boolean;
  isPageTitle?: boolean;
}) {
  const Heading = isPageTitle ? "h1" : "h3";
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 text-center",
        isCompact ? "px-4 py-6" : "blueprint rounded-xl border bg-card px-6 py-14",
      )}
    >
      <span
        className={cn(
          "flex items-center justify-center rounded-full border border-ring/30 bg-ring/10",
          isCompact ? "size-9" : "size-11",
        )}
      >
        <Icon aria-hidden="true" className="size-5 text-ring" />
      </span>
      {isPageTitle && <title>{title}</title>}
      <div>
        <Heading className="font-semibold text-base tracking-[-0.01em]">{title}</Heading>
        {description && <p className="mt-1 max-w-sm text-pretty text-muted-foreground text-sm">{description}</p>}
      </div>
      {action}
    </div>
  );
}
