import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function PageHeader({
  title,
  description,
  icon: Icon,
  actions,
  help,
}: {
  title: string;
  description?: ReactNode;
  icon?: LucideIcon;
  actions?: ReactNode;
  help?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {Icon && (
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]">
            <Icon aria-hidden="true" className="size-4.5 text-ring" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-balance font-semibold text-[28px] leading-tight tracking-[-0.03em]">{title}</h1>
          {description && <p className="mt-1 text-pretty text-muted-foreground text-sm">{description}</p>}
          {help}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
