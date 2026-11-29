const hero = document.querySelector<HTMLElement>("[data-hero-key]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

if (hero && !reduced) {
  for (const element of hero.querySelectorAll<HTMLElement>("[data-key-text]")) {
    const target = element.dataset["keyText"] ?? "";
    const node = [...element.childNodes].find(
      (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
    );
    if (!node || target.startsWith("mk_")) {
      continue;
    }
    let frame = 0;
    const frames = 22;
    const timer = window.setInterval(() => {
      frame += 1;
      const settled = Math.floor((frame / frames) * target.length);
      node.textContent = [...target]
        .map((char, index) =>
          index < settled ? char : (ALPHABET[Math.floor(Math.random() * ALPHABET.length)] ?? char),
        )
        .join("");
      if (frame >= frames) {
        clearInterval(timer);
        node.textContent = target;
      }
    }, 40);
  }
}

export {};
