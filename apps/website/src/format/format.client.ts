import { decodeBundle, runPlaygroundVector } from "./format.playground.ts";
import { playgroundChoices } from "./format.vectors.ts";

const root = document.querySelector<HTMLElement>("[data-playground]");

function setField(scope: ParentNode, name: string, value: string): void {
  const element = scope.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (element) {
    element.textContent = value;
  }
}

function setRow(scope: ParentNode, name: string, visible: boolean): void {
  const element = scope.querySelector<HTMLElement>(`[data-row="${name}"]`);
  if (element) {
    element.hidden = !visible;
  }
}

if (root) {
  const form = root.querySelector<HTMLFormElement>("[data-playground-form]");
  const output = root.querySelector<HTMLElement>("[data-playground-output]");
  const none = root.querySelector<HTMLElement>("[data-none]")?.dataset["none"] ?? "-";
  const instant = (seconds: number | null) => (seconds === null ? none : new Date(seconds * 1000).toISOString());

  form?.removeAttribute("hidden");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const key = new FormData(form).get("vector");
    const choice = playgroundChoices.find((item) => item.key === key);
    if (!choice || !output) {
      return;
    }
    const waiting = output.querySelector<HTMLElement>('[data-out="waiting"]');
    let outcome: Awaited<ReturnType<typeof runPlaygroundVector>>;
    try {
      outcome = await runPlaygroundVector(choice.vector);
    } catch {
      waiting?.removeAttribute("hidden");
      output.querySelector<HTMLElement>('[data-out="details"]')?.setAttribute("hidden", "");
      output.querySelector<HTMLElement>('[data-out="decoded"]')?.setAttribute("hidden", "");
      if (waiting) {
        waiting.textContent = waiting.dataset["failed"] ?? "";
      }
      return;
    }
    const verdict = output.querySelector<HTMLElement>("[data-verdict]");
    if (verdict) {
      verdict.textContent = `${verdict.dataset["label"] ?? ""}: ${outcome.result}`;
    }
    const decoded = decodeBundle(choice.vector.input.bundle);
    output.querySelector<HTMLElement>('[data-out="waiting"]')?.setAttribute("hidden", "");
    output.querySelector<HTMLElement>('[data-out="details"]')?.removeAttribute("hidden");
    output.querySelector<HTMLElement>('[data-out="decoded"]')?.removeAttribute("hidden");
    setField(output, "result", outcome.result);
    setField(output, "reason", outcome.reason ?? none);
    setField(output, "code", outcome.code ?? none);
    setField(output, "features", outcome.features.length > 0 ? outcome.features.join(", ") : none);
    setField(output, "limits", Object.keys(outcome.limits).length > 0 ? JSON.stringify(outcome.limits) : none);
    setField(output, "plan", outcome.plan ?? none);
    setField(output, "exp", instant(outcome.exp));
    setField(output, "graceUntil", instant(outcome.graceUntil));
    setField(output, "now", instant(choice.vector.input.now));
    setField(output, "certificate", decoded?.certificate ? JSON.stringify(decoded.certificate, null, 2) : none);
    setField(output, "license", decoded?.license ? JSON.stringify(decoded.license, null, 2) : none);
    setRow(output, "reason", outcome.reason !== null);
    setRow(output, "code", outcome.code !== null);
    setRow(output, "features", outcome.result !== "error");
    setRow(output, "limits", outcome.result !== "error");
    setRow(output, "plan", outcome.result !== "error");
    setRow(output, "exp", outcome.result !== "error");
    setRow(output, "graceUntil", outcome.result !== "error");
  });
}
