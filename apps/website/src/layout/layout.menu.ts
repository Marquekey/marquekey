export interface MenuLike {
  open: boolean;
  contains(node: unknown): boolean;
  focusToggle(): void;
}

export type DismissEvent = { kind: "escape" } | { kind: "outside"; target: unknown };

export function dismissMenus(menus: Iterable<MenuLike>, event: DismissEvent): void {
  for (const menu of menus) {
    if (!menu.open) {
      continue;
    }
    if (event.kind === "escape") {
      menu.open = false;
      menu.focusToggle();
    } else if (!menu.contains(event.target)) {
      menu.open = false;
    }
  }
}

export function toMenuLike(details: HTMLDetailsElement): MenuLike {
  return {
    get open() {
      return details.open;
    },
    set open(value: boolean) {
      details.open = value;
    },
    contains: (node) => node instanceof Node && details.contains(node),
    focusToggle: () => details.querySelector("summary")?.focus(),
  };
}
