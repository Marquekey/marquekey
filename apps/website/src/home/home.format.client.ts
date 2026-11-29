const format = document.querySelector<HTMLElement>("[data-format]");

if (format) {
  const decoded = format.querySelector<HTMLElement>("[data-format-decoded]");
  const name = format.querySelector<HTMLElement>("[data-format-name]");
  const parts = [...format.querySelectorAll<HTMLButtonElement>("[data-part]")];
  for (const part of parts) {
    part.addEventListener("click", () => {
      const id = part.dataset["part"] ?? "license";
      for (const other of parts) {
        other.setAttribute("aria-pressed", String(other === part));
      }
      if (name) {
        name.textContent = id;
      }
      if (decoded) {
        decoded.textContent = decoded.dataset[id] ?? "";
        decoded.classList.remove("mk-decoded-in");
        void decoded.offsetWidth;
        decoded.classList.add("mk-decoded-in");
      }
    });
  }
}

export {};
