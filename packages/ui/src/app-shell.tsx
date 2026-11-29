import type { ReactNode } from "react";
import { cn } from "./class-names.ts";
import { ColorSchemeToggle } from "./color-scheme.tsx";
import { SkipLink } from "./skip-link.tsx";

export function AppShell({
  brand,
  actions,
  toolbar,
  nav,
  banner,
  dataMode,
  children,
}: {
  brand: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  nav?: ReactNode;
  banner?: ReactNode;
  dataMode?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground" data-mode={dataMode}>
      <SkipLink />
      {banner}
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
        <div
          className={cn(
            "flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6",
            !nav && "mx-auto w-full max-w-5xl",
          )}
        >
          <span translate="no" className="flex items-center gap-2 font-[650] text-[1.05rem] tracking-[-0.02em]">
            {brand}
          </span>
          <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-2">
            {actions}
            <ColorSchemeToggle />
          </div>
        </div>
        {toolbar && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-4 py-2 sm:px-6">
            {toolbar}
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {nav}
        <main
          id="main"
          tabIndex={-1}
          className={cn(
            "min-w-0 flex-1 px-4 py-6 outline-none sm:px-6",
            nav ? "md:px-8 md:py-8" : "mx-auto w-full max-w-5xl py-8",
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
