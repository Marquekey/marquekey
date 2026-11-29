import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "./class-names.ts";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-medium text-xs tabular-nums [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      tone: {
        neutral: "bg-muted text-muted-foreground",
        success: "border-success/40 bg-success/8 text-success",
        warning: "border-warning/40 bg-warning/8 text-warning",
        destructive: "border-destructive/40 bg-destructive/8 text-destructive",
        outline: "bg-transparent text-foreground",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

type Tone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;

const GLYPH_COLOR: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
  neutral: "text-muted-foreground",
  outline: "text-muted-foreground",
};

const GLYPH_SHAPE: Record<Tone, React.ReactNode> = {
  success: <circle cx="5" cy="5" r="4" fill="currentColor" />,
  warning: <path d="M5 0.8 9.4 9H0.6Z" fill="currentColor" />,
  destructive: (
    <path d="M1.5 1.5 8.5 8.5M8.5 1.5 1.5 8.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  ),
  neutral: <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  outline: <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />,
};

function StatusGlyph({ tone, isInProgress = false, label }: { tone: Tone; isInProgress?: boolean; label?: string }) {
  const text = label ? <span className="sr-only">{label}</span> : null;
  if (isInProgress) {
    return (
      <>
        <svg
          aria-hidden="true"
          viewBox="0 0 10 10"
          className="size-2.5 shrink-0 animate-spin text-ring motion-reduce:animate-none"
        >
          <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5" />
          <path
            d="M5 1.5A3.5 3.5 0 0 1 8.5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        {text}
      </>
    );
  }
  return (
    <>
      <svg aria-hidden="true" viewBox="0 0 10 10" className={cn("size-2.5 shrink-0", GLYPH_COLOR[tone])}>
        {GLYPH_SHAPE[tone]}
      </svg>
      {text}
    </>
  );
}

export function Badge({
  className,
  tone,
  hasGlyph = false,
  isInProgress = false,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    hasGlyph?: boolean;
    isInProgress?: boolean;
  }) {
  return (
    <span className={cn(badgeVariants({ tone, className }))} {...props}>
      {(hasGlyph || isInProgress) && <StatusGlyph tone={tone ?? "neutral"} isInProgress={isInProgress} />}
      {children}
    </span>
  );
}
