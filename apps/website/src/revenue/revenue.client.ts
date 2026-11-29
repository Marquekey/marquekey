import { localeFromHtml } from "../infra/i18n.ts";
import { revenueCopy as localized } from "./revenue.copy.ts";
import { money } from "./revenue.money.ts";

const locale = localeFromHtml();
const revenueCopy = localized[locale];
const root = document.querySelector<HTMLElement>("[data-revenue]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (root) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const panel = root.querySelector<HTMLElement>("[role=tabpanel]");
  const body = root.querySelector<HTMLElement>("[data-revenue-body]");
  const ledger = root.querySelector<HTMLElement>("[data-revenue-ledger]");
  const total = root.querySelector<HTMLElement>("[data-revenue-total]");
  const tag = root.querySelector<HTMLElement>("[data-revenue-tag]");
  const cta = root.querySelector<HTMLElement>("[data-revenue-cta]");
  const card = root.querySelector<HTMLElement>("[data-revenue-card]");
  let frame = 0;

  const countTo = (target: number) => {
    if (!total) {
      return;
    }
    cancelAnimationFrame(frame);
    if (reduced) {
      total.textContent = money(target, locale);
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 900);
      const eased = 1 - (1 - progress) ** 3;
      total.textContent = money(Math.round(target * eased * 100) / 100, locale);
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
  };

  const show = (id: string, focus = false) => {
    const model = revenueCopy.models.find((item) => item.id === id);
    if (!model || !ledger || !body || !panel) {
      return;
    }
    for (const tab of tabs) {
      const selected = tab.dataset["model"] === id;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focus) {
        tab.focus();
      }
    }
    panel.setAttribute("aria-labelledby", `revenue-tab-${id}`);
    body.textContent = model.body;
    const isEnterprise = model.group === "enterprise";
    tag?.toggleAttribute("data-shown", isEnterprise);
    cta?.toggleAttribute("data-shown", isEnterprise);
    card?.classList.toggle("border-accent/50", isEnterprise);
    ledger.replaceChildren(
      ...model.ledger.map((item) => {
        const row = document.createElement("li");
        row.className = "mk-ledger-in flex items-center justify-between gap-4 px-5 py-3.5";
        const label = document.createElement("span");
        label.className = "min-w-0";
        const who = document.createElement("span");
        who.className = "block truncate font-medium text-ink";
        who.textContent = item.who;
        const what = document.createElement("span");
        what.className = "block truncate text-sm text-ink-muted";
        what.textContent = item.what;
        label.append(who, what);
        const amount = document.createElement("span");
        amount.className = "shrink-0 font-mono text-[0.9375rem] tabular-nums text-ok";
        amount.textContent = money(item.amount, locale);
        row.append(label, amount);
        return row;
      }),
    );
    countTo(model.ledger.reduce((sum, item) => sum + item.amount, 0));
  };

  for (const tab of tabs) {
    tab.addEventListener("click", () => show(tab.dataset["model"] ?? ""));
    tab.addEventListener("keydown", (event) => {
      const index = tabs.indexOf(tab);
      const steps: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
      const step = steps[event.key] ?? 0;
      if (step === 0) {
        return;
      }
      event.preventDefault();
      const next = tabs[(index + step + tabs.length) % tabs.length];
      show(next?.dataset["model"] ?? "", true);
    });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        return;
      }
      observer.disconnect();
      show(tabs[0]?.dataset["model"] ?? "");
    },
    { threshold: 0.3 },
  );
  observer.observe(root);
}
