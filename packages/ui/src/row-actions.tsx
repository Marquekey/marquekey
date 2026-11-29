import type { LucideIcon } from "lucide-react";
import { MoreHorizontal } from "lucide-react";
import { Fragment, useId } from "react";
import { Button } from "./button.tsx";
import { Menu, MenuItem, MenuSeparator } from "./menu.tsx";

export interface RowAction {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  isDestructive?: boolean;
  disabledReason?: string;
}

export function RowActions({ label, actions }: { label: string; actions: RowAction[] }) {
  const id = useId();
  if (actions.length === 0) {
    return null;
  }
  return (
    <Menu
      align="end"
      className="min-w-44"
      trigger={({ toggle, triggerProps }) => (
        <Button variant="ghost" size="icon-md" aria-label={label} onClick={toggle} {...triggerProps}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      )}
    >
      {(close) =>
        actions.map((action, index) => (
          <Fragment key={action.label}>
            {action.isDestructive && index > 0 && <MenuSeparator />}
            <MenuItem
              tone={action.isDestructive ? "destructive" : "default"}
              aria-disabled={action.disabledReason ? true : undefined}
              aria-labelledby={action.disabledReason ? `${id}-${index}-label` : undefined}
              aria-describedby={action.disabledReason ? `${id}-${index}-reason` : undefined}
              className={action.disabledReason ? "opacity-60" : undefined}
              onClick={() => {
                if (action.disabledReason) {
                  return;
                }
                close();
                action.onSelect();
              }}
            >
              <action.icon aria-hidden="true" />
              <span className="flex flex-col">
                <span id={`${id}-${index}-label`}>{action.label}</span>
                {action.disabledReason ? (
                  <span id={`${id}-${index}-reason`} className="text-muted-foreground text-xs">
                    {action.disabledReason}
                  </span>
                ) : null}
              </span>
            </MenuItem>
          </Fragment>
        ))
      }
    </Menu>
  );
}
