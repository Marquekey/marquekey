for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const idle = button.textContent ?? "";
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset["copy"] ?? "");
      button.textContent = button.dataset["copiedLabel"] ?? idle;
      setTimeout(() => {
        button.textContent = idle;
      }, 1600);
    } catch {}
  });
}

export {};
