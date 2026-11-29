for (const toggle of document.querySelectorAll<HTMLButtonElement>("[data-whitelabel] [role=switch]")) {
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-checked", String(toggle.getAttribute("aria-checked") !== "true"));
  });
}

const modes = document.querySelector<HTMLElement>("[data-modes]");
if (modes) {
  const result = modes.querySelector<HTMLElement>("[data-result]");
  const text = modes.querySelector<HTMLElement>("[data-result-text]");
  for (const option of modes.querySelectorAll<HTMLButtonElement>("[data-mode-option]")) {
    option.addEventListener("click", () => {
      const value = option.dataset["modeOption"] ?? "test";
      for (const other of modes.querySelectorAll<HTMLButtonElement>("[data-mode-option]")) {
        other.setAttribute("aria-pressed", String(other === option));
      }
      if (result) {
        result.dataset["result"] = value;
      }
      if (text) {
        text.textContent = text.dataset[value] ?? "";
      }
    });
  }
}

export {};
