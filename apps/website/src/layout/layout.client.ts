import { dismissMenus, toMenuLike } from "./layout.menu.ts";

const header = document.querySelector<HTMLElement>("[data-site-header]");
if (header) {
  const update = () => header.toggleAttribute("data-scrolled", window.scrollY > 8);
  update();
  window.addEventListener("scroll", update, { passive: true });
}

const dialog = document.querySelector<HTMLDialogElement>("[data-menu-dialog]");
document.querySelector("[data-menu-open]")?.addEventListener("click", () => dialog?.showModal());
document.querySelector("[data-menu-close]")?.addEventListener("click", () => dialog?.close());
for (const link of document.querySelectorAll("[data-menu-link]")) {
  link.addEventListener("click", () => dialog?.close());
}

const menus = [...document.querySelectorAll<HTMLDetailsElement>("[data-language-menu]")].map(toMenuLike);
if (menus.length > 0) {
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      dismissMenus(menus, { kind: "escape" });
    }
  });
  document.addEventListener("pointerdown", (event) => dismissMenus(menus, { kind: "outside", target: event.target }));
}
