import { localeFromHtml } from "../infra/i18n.ts";
import { contactSalesCopy } from "./contact-sales.copy.ts";
import {
  buildLeadBody,
  type FieldErrors,
  FORM_FIELDS,
  type FormField,
  type FormInput,
  fillTemplate,
  hashRequest,
  interestOfPlan,
  openingSelection,
  type SubmitOutcome,
  submitLead,
  TEXT_LIMITS,
  validateForm,
} from "./contact-sales.form.ts";

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme: "light";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
};

function turnstileApi(): TurnstileApi | null {
  const api: unknown = Reflect.get(window, "turnstile");
  if (typeof api !== "object" || api === null || typeof Reflect.get(api, "render") !== "function") {
    return null;
  }
  return api as TurnstileApi;
}

function loadTurnstile(): Promise<TurnstileApi> {
  return new Promise((resolve, reject) => {
    const existing = turnstileApi();
    if (existing) {
      resolve(existing);
      return;
    }
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.addEventListener("load", () => {
      const api = turnstileApi();
      if (api) {
        resolve(api);
        return;
      }
      reject(new Error("turnstile missing"));
    });
    script.addEventListener("error", () => reject(new Error("turnstile failed to load")));
    document.head.append(script);
  });
}

function isPlainPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

function initContactSales() {
  const dialog = document.querySelector<HTMLDialogElement>("[data-contact-sales-dialog]");
  const form = dialog?.querySelector<HTMLFormElement>("[data-contact-sales-form]");
  const submit = dialog?.querySelector<HTMLButtonElement>("[data-contact-sales-submit]");
  const status = dialog?.querySelector<HTMLElement>("[data-contact-sales-status]");
  const success = dialog?.querySelector<HTMLElement>("[data-contact-sales-success]");
  const container = dialog?.querySelector<HTMLElement>("[data-turnstile]");
  if (!dialog || !form || !submit || !status || !success || !container) {
    return;
  }
  const copy = contactSalesCopy[localeFromHtml()];
  const siteKey = dialog.dataset.turnstileSiteKey ?? "";
  const salesEmail = dialog.dataset.salesEmail ?? "";
  let opener: HTMLElement | null = null;
  let sourceAction: string | null = null;
  let token = "";
  let widgetId = "";
  let api: TurnstileApi | null = null;
  let isTurnstileDown = false;
  let isSending = false;
  let mounting: Promise<void> | null = null;

  const control = (field: FormField | "website") => {
    const element = form.elements.namedItem(field);
    return element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement
      ? element
      : null;
  };

  const readInput = (): FormInput => {
    const input = {} as FormInput;
    for (const field of FORM_FIELDS) {
      input[field] = control(field)?.value ?? "";
    }
    return input;
  };

  const showStatus = (message: string, withEmail = false) => {
    status.replaceChildren();
    if (message === "") {
      return;
    }
    requestAnimationFrame(() => {
      status.replaceChildren(message);
      if (!withEmail) {
        return;
      }
      const link = document.createElement("a");
      link.href = `mailto:${salesEmail}`;
      link.className = "font-medium text-accent-ink underline underline-offset-4";
      link.textContent = salesEmail;
      status.append(" ", link, ".");
    });
  };

  const showFieldErrors = (messages: Partial<Record<FormField, string>>) => {
    for (const field of FORM_FIELDS) {
      const message = messages[field] ?? "";
      const slot = form.querySelector<HTMLElement>(`[data-error-for="${field}"]`);
      if (slot) {
        slot.textContent = message;
      }
      control(field)?.setAttribute("aria-invalid", String(message !== ""));
    }
    const first = FORM_FIELDS.find((field) => messages[field] !== undefined);
    if (first) {
      control(first)?.focus();
    }
  };

  const messagesOf = (errors: FieldErrors) => {
    const messages: Partial<Record<FormField, string>> = {};
    for (const field of FORM_FIELDS) {
      const error = errors[field];
      if (error) {
        messages[field] = fillTemplate(copy.errors[error], { max: TEXT_LIMITS[field] ?? 0 });
      }
    }
    return messages;
  };

  const resetTurnstile = () => {
    token = "";
    if (api && widgetId) {
      api.reset(widgetId);
    }
  };

  const mountTurnstile = async () => {
    try {
      const loaded = await loadTurnstile();
      api = loaded;
      widgetId = loaded.render(container, {
        sitekey: siteKey,
        theme: "light",
        callback: (value) => {
          token = value;
          isTurnstileDown = false;
        },
        "expired-callback": () => {
          token = "";
        },
        "error-callback": () => {
          token = "";
          isTurnstileDown = true;
        },
      });
    } catch {
      isTurnstileDown = true;
      showStatus(copy.down, true);
    }
  };

  const showForm = () => {
    success.hidden = true;
    form.hidden = false;
  };

  const syncInterest = () => {
    const plan = control("plan")?.value ?? "";
    const derived = interestOfPlan(plan);
    const interestControl = control("interest");
    if (interestControl && (derived || plan === "not-sure")) {
      interestControl.value = derived ?? "";
    }
  };

  const open = (
    from: HTMLElement | null,
    action: string | null,
    interest: string | null,
    plan: string | null = null,
  ) => {
    opener = from;
    sourceAction = action;
    if (!success.hidden) {
      form.reset();
      showFieldErrors({});
      showStatus("");
      showForm();
    }
    const interestControl = control("interest");
    const planControl = control("plan");
    const selection = openingSelection(plan, interest);
    if (planControl) {
      planControl.value = selection.plan;
    }
    if (interestControl) {
      interestControl.value = selection.interest;
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    const first = interestControl && interestControl.value !== "" ? control("firstName") : interestControl;
    first?.focus();
    if (siteKey !== "" && mounting === null) {
      mounting = mountTurnstile();
    }
  };

  const describe = (outcome: Exclude<SubmitOutcome, { kind: "ok" }>) => {
    if (outcome.kind === "turnstile") {
      return { message: `${copy.turnstile} ${copy.orWrite}`, withEmail: true };
    }
    if (outcome.kind === "rateLimited") {
      return { message: copy.rateLimited, withEmail: false };
    }
    if (outcome.kind === "invalid") {
      return { message: copy.checkFields, withEmail: false };
    }
    return { message: copy.down, withEmail: true };
  };

  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-contact-sales]") : null;
    if (!target || !isPlainPrimaryClick(event)) {
      return;
    }
    event.preventDefault();
    open(
      target,
      target.dataset.contactSales ?? null,
      target.dataset.contactSalesInterest ?? null,
      target.dataset.contactSalesPlan ?? null,
    );
  });

  for (const button of dialog.querySelectorAll("[data-contact-sales-close]")) {
    button.addEventListener("click", () => {
      if (!isSending) {
        dialog.close();
      }
    });
  }

  dialog.addEventListener("cancel", (event) => {
    if (isSending) {
      event.preventDefault();
    }
  });

  dialog.addEventListener("close", () => {
    if (hashRequest(window.location.hash)) {
      history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
    (opener ?? document.querySelector<HTMLElement>("#main"))?.focus();
    opener = null;
  });

  control("plan")?.addEventListener("change", syncInterest);

  const showSuccess = (input: FormInput) => {
    const titleSlot = success.querySelector<HTMLElement>("[data-contact-sales-success-title]");
    const bodySlot = success.querySelector<HTMLElement>("[data-contact-sales-success-body]");
    const values = { firstName: input.firstName.trim(), email: input.email.trim() };
    if (titleSlot) {
      titleSlot.textContent = fillTemplate(copy.successTitle, values);
    }
    if (bodySlot) {
      bodySlot.textContent = fillTemplate(copy.successBody, values);
    }
    form.hidden = true;
    success.hidden = false;
    success.focus();
    resetTurnstile();
  };

  const blockedBeforeSending = (input: FormInput): boolean => {
    const errors = validateForm(input);
    const messages = messagesOf(errors);
    showFieldErrors(messages);
    if (Object.keys(messages).length > 0) {
      const isFreeEmail = errors.email === "workEmail";
      showStatus(isFreeEmail ? `${copy.checkFields} ${copy.noWorkEmail}` : copy.checkFields, isFreeEmail);
      return true;
    }
    if (siteKey !== "" && token === "") {
      showStatus(isTurnstileDown ? copy.down : `${copy.turnstile} ${copy.orWrite}`, true);
      if (!isTurnstileDown) {
        container.querySelector("iframe")?.focus();
      }
      return true;
    }
    return false;
  };

  const showFailure = (outcome: Exclude<SubmitOutcome, { kind: "ok" }>) => {
    if (outcome.kind === "invalid") {
      showFieldErrors(Object.fromEntries(outcome.fields.map((field) => [field, copy.errors.server])));
    }
    const { message, withEmail } = describe(outcome);
    showStatus(message, withEmail);
    resetTurnstile();
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSending) {
      return;
    }
    const input = readInput();
    if (blockedBeforeSending(input)) {
      return;
    }
    isSending = true;
    submit.disabled = true;
    submit.textContent = copy.sending;
    showStatus("");
    const body = buildLeadBody(input, {
      sourcePath: window.location.pathname,
      sourceAction,
      turnstileToken: token === "" ? null : token,
      website: control("website")?.value ?? "",
    });
    const outcome = await submitLead(fetch, body);
    isSending = false;
    submit.disabled = false;
    submit.textContent = copy.submit;
    if (outcome.kind === "ok") {
      showSuccess(input);
      return;
    }
    showFailure(outcome);
  });

  const openFromHash = () => {
    const request = hashRequest(window.location.hash);
    if (request) {
      open(null, request.sourceAction, request.interest, request.plan);
    }
  };
  window.addEventListener("hashchange", openFromHash);
  openFromHash();
}

initContactSales();
