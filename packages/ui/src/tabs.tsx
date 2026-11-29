import type { KeyboardEvent, ReactNode } from "react";
import { FOCUS_RING } from "./button.tsx";
import { cn } from "./class-names.ts";

const NEXT_INDEX: Record<string, (index: number, count: number) => number> = {
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

const tabId = (idBase: string, value: string) => `${idBase}-tab-${value}`;
const panelId = (idBase: string) => `${idBase}-panel`;

export function TabPanel({
  idBase,
  value,
  className,
  children,
}: {
  idBase: string;
  value: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="tabpanel" id={panelId(idBase)} aria-labelledby={tabId(idBase, value)} className={className}>
      {children}
    </div>
  );
}

export function Tabs<Value extends string>({
  label,
  idBase,
  tabs,
  value,
  onChange,
}: {
  label: string;
  idBase?: string;
  tabs: readonly { value: Value; label: string; count?: number; isMarked?: boolean; badge?: string }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = NEXT_INDEX[event.key];
    const current = tabs.findIndex((tab) => tab.value === value);
    const target = next ? tabs[next(current, tabs.length)] : undefined;
    if (!target) {
      return;
    }
    event.preventDefault();
    onChange(target.value);
    const button = event.currentTarget.querySelector<HTMLButtonElement>(`[data-value="${CSS.escape(target.value)}"]`);
    button?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={moveFocus}
      className="inline-flex max-w-full gap-1 overflow-x-auto rounded-full border bg-muted/60 p-1"
    >
      {tabs.map((tab) => {
        const isSelected = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            data-value={tab.value}
            id={idBase ? tabId(idBase, tab.value) : undefined}
            aria-controls={idBase && isSelected ? panelId(idBase) : undefined}
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onChange(tab.value)}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1 font-medium text-muted-foreground text-sm transition-colors hover:text-foreground pointer-coarse:py-2.5",
              FOCUS_RING,
              "focus-visible:ring-offset-1",
              isSelected && "bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06)] ring-1 ring-border",
            )}
          >
            {tab.label}
            {tab.isMarked && <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />}
            {tab.count !== undefined && <span className="text-muted-foreground text-xs tabular-nums">{tab.count}</span>}
            {tab.badge && (
              <span className="rounded-full border border-warning/40 bg-warning/8 px-1.5 py-px font-medium text-[0.6875rem] text-warning">
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
