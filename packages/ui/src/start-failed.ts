export function showStartFailed(container: HTMLElement, error: unknown) {
  console.error(error);
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.style.cssText = "margin:0;padding:24px;font-family:system-ui,sans-serif";
  message.textContent = "Couldn't start. Reload the page.";
  container.replaceChildren(message);
}
