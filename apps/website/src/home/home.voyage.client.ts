const section = document.querySelector<HTMLElement>("[data-voyage]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (section) {
  const ship = section.querySelector<SVGGElement>("[data-voyage-ship]");
  const wake = section.querySelector<SVGPathElement>("[data-voyage-wake]");
  const animations = section.querySelectorAll<SVGAnimationElement>("animate, animateMotion");
  const setStage = (stage: number) => section.setAttribute("data-stage", String(stage));

  if (reduced) {
    ship?.setAttribute("transform", "translate(833 70)");
    wake?.setAttribute("stroke-dashoffset", "0");
    setStage(3);
  } else {
    section.setAttribute("data-sailing", "");
    setStage(1);
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) {
          return;
        }
        observer.disconnect();
        ship?.removeAttribute("transform");
        for (const animation of animations) {
          animation.beginElement();
        }
        window.setTimeout(() => setStage(2), 3200);
        window.setTimeout(() => setStage(3), 7000);
      },
      { threshold: 0.45 },
    );
    observer.observe(section);
  }
}

export {};
