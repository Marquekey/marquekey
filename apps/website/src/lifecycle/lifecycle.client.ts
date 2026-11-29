import { localeFromHtml } from "../infra/i18n.ts";
import { lifecycleCopy } from "./lifecycle.copy.ts";

const copy = lifecycleCopy[localeFromHtml()];

type Status = keyof typeof copy.statuses;
type State = { status: Status; plan: "team" | "business"; seats: number; key: string };

const root = document.querySelector<HTMLElement>("[data-lifecycle]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

const randomKey = () => {
  const groups = Array.from({ length: 4 }, () =>
    Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join(""),
  );
  return `${copy.key}${groups.join("-")}`;
};

if (root) {
  const INITIAL: State = { status: "trial", plan: "team", seats: 5, key: "mk_lic_live_PN4QX-7TKWB-HM2RZ-C9DVA" };
  let state: State = INITIAL;
  let clock = 9 * 60;
  let surface = 0;
  let timers: number[] = [];
  const stateEl = root.querySelector<HTMLElement>("[data-lifecycle-state]");
  const planEl = root.querySelector<HTMLElement>("[data-lifecycle-plan]");
  const seatsEl = root.querySelector<HTMLElement>("[data-lifecycle-seats]");
  const keyEl = root.querySelector<HTMLElement>("[data-lifecycle-key]");
  const checkEl = root.querySelector<HTMLElement>("[data-lifecycle-check]");
  const log = root.querySelector<HTMLElement>("[data-lifecycle-log]");
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-action]")];
  const initialLog = log?.innerHTML ?? "";

  const allowed = (action: string): boolean => {
    if (state.status === "revoked") {
      return action === "reset";
    }
    switch (action) {
      case "convert":
        return state.status === "trial";
      case "seats":
      case "upgrade":
        return state.status === "active" && (action === "seats" || state.plan === "team");
      case "suspend":
        return state.status === "active";
      case "resume":
        return state.status === "suspended";
      default:
        return true;
    }
  };

  const render = () => {
    if (stateEl) {
      stateEl.dataset["lifecycleState"] = state.status;
      stateEl.textContent = copy.statuses[state.status];
    }
    if (planEl) {
      planEl.textContent = copy.plans[state.plan];
    }
    if (seatsEl) {
      seatsEl.textContent = String(state.seats);
    }
    if (keyEl) {
      keyEl.textContent = state.key;
    }
    if (checkEl) {
      const unlocked = state.plan === "business" && state.status === "active";
      checkEl.textContent = String(unlocked);
      checkEl.dataset["on"] = String(unlocked);
    }
    for (const button of buttons) {
      button.disabled = !allowed(button.dataset["action"] ?? "");
    }
  };

  const append = (text: string) => {
    if (!log) {
      return;
    }
    clock += 7 + Math.floor(Math.random() * 40);
    const time = `${String(Math.floor(clock / 60) % 24).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}`;
    const where = copy.surfaces[surface % copy.surfaces.length] ?? "";
    surface += 1;
    const row = document.createElement("li");
    row.className = "mk-log-in grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 px-5 py-3";
    const stamp = document.createElement("span");
    stamp.className = "text-code-muted";
    stamp.textContent = time;
    const body = document.createElement("span");
    const line = document.createElement("span");
    line.className = "text-code-ink";
    line.textContent = text;
    const meta = document.createElement("span");
    meta.className = "mt-0.5 block text-code-muted";
    meta.textContent = `${where} · ${copy.webhookSent}`;
    body.append(line, meta);
    row.append(stamp, body);
    log.prepend(row);
    while (log.children.length > 7) {
      log.lastElementChild?.remove();
    }
  };

  const run = (action: string) => {
    if (!allowed(action)) {
      return;
    }
    if (action === "reset") {
      state = INITIAL;
      clock = 9 * 60;
      surface = 0;
      if (log) {
        log.innerHTML = initialLog;
      }
      render();
      return;
    }
    const entry = copy.actions.find((item) => item.id === action);
    if (action === "convert") {
      state = { ...state, status: "active" };
    }
    if (action === "seats") {
      state = { ...state, seats: state.seats + 10 };
    }
    if (action === "upgrade") {
      state = { ...state, plan: "business" };
    }
    if (action === "suspend") {
      state = { ...state, status: "suspended" };
    }
    if (action === "resume") {
      state = { ...state, status: "active" };
    }
    if (action === "rotate") {
      state = { ...state, key: randomKey() };
    }
    if (action === "revoke") {
      state = { ...state, status: "revoked" };
    }
    render();
    if (entry) {
      append(entry.log.replace("{seats}", String(state.seats)));
    }
  };

  const stop = () => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers = [];
    for (const button of buttons) {
      button.removeAttribute("data-pulse");
    }
  };

  root.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-action]") : null;
    if (!button || !event.isTrusted) {
      return;
    }
    stop();
    run(button.dataset["action"] ?? "");
  });

  render();

  if (!reduced) {
    const script = ["convert", "seats", "upgrade", "suspend", "resume"];
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) {
          return;
        }
        observer.disconnect();
        script.forEach((action, index) => {
          const button = buttons.find((item) => item.dataset["action"] === action);
          timers.push(window.setTimeout(() => button?.setAttribute("data-pulse", ""), 600 + index * 1500));
          timers.push(
            window.setTimeout(
              () => {
                button?.removeAttribute("data-pulse");
                run(action);
              },
              1100 + index * 1500,
            ),
          );
        });
      },
      { threshold: 0.4 },
    );
    observer.observe(root);
  }
}
