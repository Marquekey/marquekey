import { expect, test } from "bun:test";
import { dismissMenus, type MenuLike } from "./layout.menu.ts";

function menu(open: boolean, inside: unknown[]): MenuLike & { focused: number } {
  return {
    open,
    focused: 0,
    contains: (node) => inside.includes(node),
    focusToggle() {
      this.focused += 1;
    },
  };
}

test("Escape closes an open menu and returns focus to its toggle", () => {
  const open = menu(true, []);
  const closed = menu(false, []);
  dismissMenus([open, closed], { kind: "escape" });
  expect(open.open).toBe(false);
  expect(open.focused).toBe(1);
  expect(closed.focused).toBe(0);
});

test("a press outside closes the menu and a press inside keeps it open", () => {
  const inside = {};
  const outside = {};
  const menus = [menu(true, [inside])];
  dismissMenus(menus, { kind: "outside", target: inside });
  expect(menus[0]?.open).toBe(true);
  dismissMenus(menus, { kind: "outside", target: outside });
  expect(menus[0]?.open).toBe(false);
  expect(menus[0]?.focused).toBe(0);
});

test("the language menu accessible name contains the visible code", async () => {
  const source = await Bun.file(new URL("./layout.language-menu.astro", import.meta.url)).text();
  expect(source).toContain("aria-label={`${layoutCopy[locale].language}: ${current?.short");
});
