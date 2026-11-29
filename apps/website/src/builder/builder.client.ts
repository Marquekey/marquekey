import { localeFromHtml } from "../infra/i18n.ts";
import { builderCopy } from "./builder.copy.ts";
import {
  type BuilderState,
  FINAL_STATE,
  formatNumber,
  jsonLines,
  licenseKey,
  MAX_FEATURES,
  MAX_LIMIT_VALUE,
  MAX_LIMITS,
  type Mode,
  monthlyPrice,
  nameProblem,
  payloadFor,
  START_STATE,
  STORE_STATE,
  stepFor,
  type Term,
  valueProblem,
} from "./builder.data.ts";

const TOKEN_CLASS = {
  key: "text-code-key",
  string: "text-code-string",
  number: "text-[#f2c58f]",
  punct: "text-code-muted",
} as const;
const SCRAMBLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const locale = localeFromHtml();
const copy = builderCopy[locale];
const root = document.querySelector<HTMLElement>("[data-builder]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (root) {
  const json = root.querySelector<HTMLElement>("[data-builder-json]");
  const keyEl = root.querySelector<HTMLElement>("[data-builder-key]");
  const status = root.querySelector<HTMLElement>("[data-builder-status]");
  const dot = root.querySelector<HTMLElement>("[data-builder-dot]");
  const featureList = root.querySelector<HTMLElement>("[data-feature-list]");
  const limitList = root.querySelector<HTMLElement>("[data-limit-list]");
  const limitTemplate = root.querySelector<HTMLTemplateElement>("[data-limit-template]");
  const featureTemplate = root.querySelector<HTMLTemplateElement>("[data-feature-template]");
  const limitForm = root.querySelector<HTMLFormElement>("[data-add-limit]");
  const featureForm = root.querySelector<HTMLFormElement>("[data-add-feature]");
  const docLayer = root.querySelector<HTMLElement>("[data-doc-layer]");
  const docTemplate = root.querySelector<HTMLTemplateElement>("[data-doc-template]");
  const panel = json?.closest<HTMLElement>(".rounded-xl") ?? null;
  let catalog: string[] = [...copy.features];
  let lastDoc = 0;
  let audience: "vendor" | "store" = "vendor";
  const storeTotal = root.querySelector<HTMLElement>("[data-store-total]");
  const storePeriod = root.querySelector<HTMLElement>("[data-store-period]");
  const storeSaving = root.querySelector<HTMLElement>("[data-store-saving]");

  const renderStore = () => {
    if (!storeTotal || !storePeriod) {
      return;
    }
    const monthly = monthlyPrice(state, copy.store);
    const { store } = copy;
    const discounted = (months: number) =>
      Math.round(monthly * months * (1 - (store.discounts[state.term] ?? 0) / 100));
    const termFigures: Record<string, () => [number, string, number, string]> = {
      semiannual: () => [discounted(6), store.halfYear, monthly * 6 - discounted(6), store.saving],
      yearly: () => [discounted(12), store.year, monthly * 12 - discounted(12), store.saving],
      perpetual: () => [
        monthly * store.perpetualMonths,
        ` ${store.once}`,
        monthly * (store.perpetualVsMonths - store.perpetualMonths),
        store.perpetualSaving,
      ],
      trial: () => [0, store.today, 0, ""],
    };
    const [amount, period, saved, note] = (termFigures[state.term] ?? (() => [monthly, store.month, 0, ""]))();
    if (storeSaving) {
      storeSaving.textContent =
        saved > 0 ? note.replace("{amount}", `${store.currency}${formatNumber(saved, locale)}`) : "";
      storeSaving.hidden = saved <= 0;
    }
    storeTotal.textContent = `${store.currency}${formatNumber(amount, locale)}`;
    storePeriod.textContent = period;
    const cta = root.querySelector<HTMLElement>("[data-store-cta]");
    if (cta) {
      cta.textContent = (state.term === "trial" ? cta.dataset["trial"] : cta.dataset["checkout"]) ?? "";
    }
  };

  const emitDocument = () => {
    if (reduced || !docLayer || !docTemplate || !panel) {
      return;
    }
    const now = performance.now();
    if (now - lastDoc < 600) {
      return;
    }
    lastDoc = now;
    const doc = docTemplate.content.firstElementChild?.cloneNode(true);
    if (!(doc instanceof HTMLElement)) {
      return;
    }
    const layer = docLayer.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    doc.style.setProperty("--doc-x", `${box.right - layer.left - 150}px`);
    doc.style.setProperty("--doc-y", `${box.top - layer.top + 40}px`);
    docLayer.append(doc);
    const drift = 60 + Math.random() * 120;
    const turn = -6 + Math.random() * 16;
    doc
      .animate(
        [
          { opacity: 0, transform: "translate(0, 0) rotate(0deg) scale(0.9)" },
          {
            opacity: 0.9,
            transform: `translate(${drift * 0.4}px, -60px) rotate(${turn * 0.5}deg) scale(1)`,
            offset: 0.25,
          },
          { opacity: 0, transform: `translate(${drift}px, -260px) rotate(${turn}deg) scale(0.8)` },
        ],
        { duration: 2600, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      )
      .finished.then(
        () => doc.remove(),
        () => doc.remove(),
      );
  };
  let state: BuilderState = FINAL_STATE;
  let timers: number[] = [];
  let scramble = 0;
  let signing = 0;

  const later = (fn: () => void, ms: number) => {
    timers.push(window.setTimeout(fn, ms));
  };

  const stopAutoplay = () => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers = [];
  };

  const renderJson = (flash: boolean) => {
    if (!json) {
      return;
    }
    const previous = new Set([...json.querySelectorAll<HTMLElement>("[data-sig]")].map((line) => line.dataset["sig"]));
    json.replaceChildren(
      ...jsonLines(payloadFor(state)).map((line) => {
        const row = document.createElement("span");
        row.className = "mk-json-line block";
        row.dataset["sig"] = line.signature;
        if (flash && !previous.has(line.signature)) {
          row.classList.add("mk-json-flash");
        }
        for (const token of line.tokens) {
          const span = document.createElement("span");
          span.className = TOKEN_CLASS[token.kind];
          span.textContent = token.text;
          row.append(span);
        }
        return row;
      }),
    );
  };

  const renderKey = () => {
    if (!keyEl) {
      return;
    }
    const target = licenseKey(state);
    clearInterval(scramble);
    if (reduced) {
      keyEl.textContent = target;
      return;
    }
    const prefix = `mk_lic_${state.mode}_`;
    let frame = 0;
    scramble = window.setInterval(() => {
      frame += 1;
      const settled = Math.floor((frame / 12) * (target.length - prefix.length));
      let text = prefix;
      for (let index = prefix.length; index < target.length; index++) {
        const char = target[index] ?? "";
        text += index - prefix.length < settled ? char : (SCRAMBLE[Math.floor(Math.random() * SCRAMBLE.length)] ?? "");
      }
      keyEl.textContent = text;
      if (frame >= 12) {
        clearInterval(scramble);
        keyEl.textContent = target;
      }
    }, 32);
  };

  const renderStatus = () => {
    if (!status || !dot) {
      return;
    }
    clearTimeout(signing);
    status.textContent = status.dataset["signing"] ?? "";
    dot.classList.add("mk-dot-signing");
    signing = window.setTimeout(
      () => {
        status.textContent = (state.mode === "live" ? status.dataset["live"] : status.dataset["test"]) ?? "";
        dot.classList.remove("mk-dot-signing");
        emitDocument();
      },
      reduced ? 0 : 420,
    );
  };

  const renderFeatures = () => {
    if (!featureList || !featureTemplate) {
      return;
    }
    for (const name of catalog) {
      let chip = featureList.querySelector<HTMLButtonElement>(`[data-feature="${CSS.escape(name)}"]`);
      if (!chip) {
        const clone = featureTemplate.content.firstElementChild?.cloneNode(true);
        if (!(clone instanceof HTMLButtonElement)) {
          continue;
        }
        clone.dataset["feature"] = name;
        const label = clone.querySelector<HTMLElement>("[data-feature-name]");
        if (label) {
          label.textContent = name;
        }
        const price = clone.querySelector<HTMLElement>("[data-feature-price]");
        const amount = copy.store.prices[name];
        if (price) {
          price.textContent = amount === undefined ? "" : `+${copy.store.currency}${amount}`;
        }
        featureList.append(clone);
        chip = clone;
      }
      chip.setAttribute("aria-pressed", String(state.features.includes(name)));
    }
  };

  const createLimitRow = (name: string): HTMLElement | null => {
    const clone = limitTemplate?.content.firstElementChild?.cloneNode(true);
    if (!(clone instanceof HTMLElement)) {
      return null;
    }
    clone.dataset["limitRow"] = name;
    const label = clone.querySelector<HTMLElement>("[data-limit-name]");
    if (label) {
      label.textContent = name;
    }
    for (const button of clone.querySelectorAll<HTMLButtonElement>("[data-limit], [data-limit-remove]")) {
      if (button.hasAttribute("data-limit")) {
        button.dataset["limit"] = name;
      } else {
        button.dataset["limitRemove"] = name;
      }
      button.setAttribute("aria-label", `${button.dataset["label"] ?? ""} ${name}`);
    }
    return clone;
  };

  const updateLimitRow = (row: HTMLElement, name: string) => {
    const value = state.limits[name] ?? 0;
    const unit = row.querySelector<HTMLElement>("[data-unit-price]");
    if (unit) {
      const eachByName: Record<string, number> = { seats: copy.store.perSeat, instances: copy.store.perInstance };
      const each = eachByName[name] ?? null;
      unit.textContent = each === null ? "" : `+${copy.store.currency}${each} ${copy.store.unit}`;
    }
    const output = row.querySelector("output");
    if (output) {
      output.textContent = formatNumber(value, locale);
    }
    const down = row.querySelector<HTMLButtonElement>('[data-dir="-1"]');
    const up = row.querySelector<HTMLButtonElement>('[data-dir="1"]');
    if (down) {
      down.disabled = value <= 0;
    }
    if (up) {
      up.disabled = value >= MAX_LIMIT_VALUE;
    }
  };

  const renderLimits = () => {
    if (!limitList || !limitTemplate) {
      return;
    }
    const names = Object.keys(state.limits);
    for (const row of limitList.querySelectorAll<HTMLElement>("[data-limit-row]")) {
      if (!names.includes(row.dataset["limitRow"] ?? "")) {
        row.remove();
      }
    }
    for (const name of names) {
      let row = limitList.querySelector<HTMLElement>(`[data-limit-row="${CSS.escape(name)}"]`);
      if (!row) {
        row = createLimitRow(name);
        if (!row) {
          continue;
        }
        limitList.append(row);
      }
      updateLimitRow(row, name);
    }
  };

  const renderControls = () => {
    renderFeatures();
    renderLimits();
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-term]")) {
      button.setAttribute("aria-pressed", String(button.dataset["term"] === state.term));
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset["mode"] === state.mode));
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-audience-option]")) {
      button.setAttribute("aria-pressed", String(button.dataset["audienceOption"] === audience));
    }
    root.dataset["audience"] = audience;
    renderStore();
  };

  const update = (next: BuilderState, flash = true) => {
    state = next;
    renderControls();
    renderJson(flash);
    renderKey();
    renderStatus();
  };

  const showError = (form: HTMLFormElement, message: string | null) => {
    const error = form.querySelector<HTMLElement>("[data-error]");
    if (error) {
      error.textContent = message ?? "";
      error.classList.toggle("hidden", message === null);
    }
    for (const input of form.querySelectorAll("input")) {
      if (message === null) {
        input.removeAttribute("aria-invalid");
      }
    }
  };

  const markInvalid = (form: HTMLFormElement, name: string) => {
    const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    input?.setAttribute("aria-invalid", "true");
    input?.focus();
  };

  const addLimit = (name: string, raw: string): boolean => {
    if (!limitForm) {
      return false;
    }
    showError(limitForm, null);
    const names = Object.keys(state.limits);
    const problem = nameProblem(name, names);
    if (problem) {
      showError(limitForm, problem === "taken" ? copy.errors.takenLimit : copy.errors.format);
      markInvalid(limitForm, "name");
      return false;
    }
    if (valueProblem(raw)) {
      showError(limitForm, copy.errors.value);
      markInvalid(limitForm, "value");
      return false;
    }
    if (names.length >= MAX_LIMITS) {
      showError(limitForm, copy.errors.fullLimits);
      return false;
    }
    update({ ...state, limits: { ...state.limits, [name]: Number(raw) } });
    limitForm.reset();
    return true;
  };

  const addFeature = (name: string) => {
    if (!featureForm) {
      return;
    }
    showError(featureForm, null);
    const problem = nameProblem(name, catalog);
    if (problem) {
      showError(featureForm, problem === "taken" ? copy.errors.takenFeature : copy.errors.format);
      markInvalid(featureForm, "name");
      return;
    }
    if (state.features.length >= MAX_FEATURES) {
      showError(featureForm, copy.errors.fullFeatures);
      return;
    }
    catalog = [...catalog, name];
    update({ ...state, features: [...state.features, name] });
    featureForm.reset();
  };

  limitForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    stopAutoplay();
    const data = new FormData(limitForm);
    addLimit(
      String(data.get("name") ?? "").trim(),
      String(data.get("value") ?? "")
        .trim()
        .replaceAll(",", ""),
    );
  });

  featureForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    stopAutoplay();
    addFeature(String(new FormData(featureForm).get("name") ?? "").trim());
  });

  for (const form of [limitForm, featureForm]) {
    form?.addEventListener("input", () => {
      stopAutoplay();
      showError(form, null);
    });
    form?.addEventListener("focusin", stopAutoplay);
  }

  const switchAudience = (option: string) => {
    stopAutoplay();
    const next = option === "store" ? "store" : "vendor";
    if (next === audience) {
      return;
    }
    audience = next;
    catalog = [...copy.features];
    featureList?.querySelectorAll("[data-feature]").forEach((chip) => {
      if (!catalog.includes((chip as HTMLElement).dataset["feature"] ?? "")) {
        chip.remove();
      }
    });
    update(audience === "store" ? STORE_STATE : FINAL_STATE);
  };

  const startCheckout = () => {
    renderKey();
    clearTimeout(signing);
    if (status && dot) {
      status.textContent = status.dataset["signing"] ?? "";
      dot.classList.add("mk-dot-signing");
      signing = window.setTimeout(
        () => {
          status.textContent = (state.term === "trial" ? status.dataset["trialIssued"] : status.dataset["paid"]) ?? "";
          dot.classList.remove("mk-dot-signing");
          emitDocument();
        },
        reduced ? 0 : 700,
      );
    }
  };

  const changeLimit = (limit: string, dir: string | undefined) => {
    const current = state.limits[limit] ?? 0;
    const value = dir === "1" ? current + stepFor(current) : current - stepFor(Math.max(0, current - 1));
    update({ ...state, limits: { ...state.limits, [limit]: Math.min(MAX_LIMIT_VALUE, Math.max(0, value)) } });
  };

  const applyDataAction = (data: DOMStringMap) => {
    const { feature, term, mode, limit, dir, limitRemove, suggestName, suggestValue } = data;
    if (feature) {
      const features = state.features.includes(feature)
        ? state.features.filter((item) => item !== feature)
        : [...state.features, feature];
      update({ ...state, features });
    } else if (term) {
      update({ ...state, term: term as Term });
    } else if (mode) {
      update({ ...state, mode: mode as Mode });
    } else if (limit) {
      changeLimit(limit, dir);
    } else if (limitRemove) {
      const limits = { ...state.limits };
      delete limits[limitRemove];
      update({ ...state, limits });
    } else if (suggestName && suggestValue) {
      addLimit(suggestName, suggestValue);
    }
  };

  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button") : null;
    if (!target || target.type === "submit") {
      return;
    }
    if (target.hasAttribute("data-builder-replay")) {
      play();
    } else if (target.dataset["audienceOption"]) {
      switchAudience(target.dataset["audienceOption"]);
    } else if (target.hasAttribute("data-store-checkout")) {
      startCheckout();
    } else {
      stopAutoplay();
      applyDataAction(target.dataset);
    }
  });

  const typeInto = (input: HTMLInputElement | null, text: string, start: number) => {
    if (!input) {
      return;
    }
    [...text].forEach((_, index) => {
      later(
        () => {
          input.value = text.slice(0, index + 1);
        },
        start + index * 55,
      );
    });
  };

  const play = () => {
    stopAutoplay();
    audience = "vendor";
    catalog = [...copy.features];
    if (reduced) {
      update(FINAL_STATE, false);
      return;
    }
    let draft: BuilderState = START_STATE;
    limitList?.replaceChildren();
    featureList?.replaceChildren();
    update(draft, false);
    const steps: ((current: BuilderState) => BuilderState)[] = [
      (current) => ({ ...current, features: ["sso"] }),
      (current) => ({ ...current, features: ["sso", "audit.export"] }),
      (current) => ({ ...current, limits: { ...current.limits, seats: 10 } }),
      (current) => ({ ...current, limits: { ...current.limits, seats: 25 } }),
      (current) => ({ ...current, features: [...current.features, "environments"] }),
      (current) => ({ ...current, limits: { ...current.limits, instances: 3 } }),
      (current) => ({ ...current, term: "yearly" }),
      (current) => ({ ...current, mode: "live" }),
    ];
    steps.forEach((step, index) => {
      later(
        () => {
          draft = step(draft);
          update(draft);
        },
        700 + index * 950,
      );
    });
    const typing = 700 + steps.length * 950 + 300;
    const name = "ai.tokens.monthly";
    const value = "1000000";
    const nameInput = limitForm?.querySelector<HTMLInputElement>('input[name="name"]') ?? null;
    const valueInput = limitForm?.querySelector<HTMLInputElement>('input[name="value"]') ?? null;
    typeInto(nameInput, name, typing);
    typeInto(valueInput, value, typing + name.length * 55 + 200);
    later(() => addLimit(name, value), typing + (name.length + value.length) * 55 + 600);
  };

  if (!reduced) {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          play();
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(root);
  }
}
