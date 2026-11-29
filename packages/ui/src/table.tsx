import { Trans } from "@lingui/react/macro";
import type { LucideIcon } from "lucide-react";
import type * as React from "react";
import { FOCUS_RING } from "./button.tsx";
import { cn } from "./class-names.ts";
import { EmptyState } from "./empty-state.tsx";
import { FormError } from "./form.tsx";

export function Table({ className, label, ...props }: React.ComponentProps<"table"> & { label?: string }) {
  const region = label ? { role: "region", "aria-label": label, tabIndex: 0 } : {};
  return (
    <div {...region} className={cn("relative w-full overflow-x-auto rounded-xl border bg-card", FOCUS_RING)}>
      <table className={cn("actions-column w-full caption-bottom text-sm tabular-nums", className)} {...props} />
    </div>
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead className={cn("eyebrow border-b bg-muted/50 text-left text-muted-foreground", className)} {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      className={cn("border-b transition-colors last:border-b-0 has-[a,button]:hover:bg-muted/50", className)}
      {...props}
    />
  );
}

const ALIGN = { start: "text-left", end: "text-right" } as const;

export function Th({
  className,
  align = "start",
  ...props
}: Omit<React.ComponentProps<"th">, "align"> & { align?: keyof typeof ALIGN }) {
  return <th scope="col" className={cn("h-10 px-4 font-medium", ALIGN[align], className)} {...props} />;
}

export function Td({
  className,
  align = "start",
  ...props
}: Omit<React.ComponentProps<"td">, "align"> & { align?: keyof typeof ALIGN }) {
  return <td className={cn("px-4 py-3 align-middle", ALIGN[align], className)} {...props} />;
}

export function TableState({
  columns,
  isLoading,
  error,
  isEmpty,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  emptyAction,
  rows = 3,
}: {
  columns: number;
  isLoading: boolean;
  error: unknown;
  isEmpty: boolean;
  emptyIcon: LucideIcon;
  emptyTitle: string;
  emptyDescription?: React.ReactNode;
  emptyAction?: React.ReactNode;
  rows?: number;
}) {
  if (error) {
    return (
      <tr>
        <td colSpan={columns} className="px-4 py-3">
          <FormError error={error} />
        </td>
      </tr>
    );
  }
  if (isLoading) {
    return Array.from({ length: rows }, (_, row) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the placeholder rows are identical and never reorder.
      <tr key={row} aria-hidden={row > 0 || undefined} className="border-b last:border-b-0">
        <td colSpan={columns} className="h-10 px-4">
          {row === 0 && (
            <span className="sr-only" role="status">
              <Trans>Loading…</Trans>
            </span>
          )}
          <span className="block h-3 w-full max-w-md animate-pulse rounded-sm bg-muted motion-reduce:animate-none" />
        </td>
      </tr>
    ));
  }
  if (!isEmpty) {
    return null;
  }
  return (
    <tr>
      <td colSpan={columns} className="p-2">
        <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} isCompact />
      </td>
    </tr>
  );
}
