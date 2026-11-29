import { expect, test } from "bun:test";

const css = await Bun.file(new URL("./infra.styles.css", import.meta.url)).text();

function tokens(): Record<string, string> {
  const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  return Object.fromEntries(
    [...root.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((match) => [match[1] ?? "", match[2] ?? ""]),
  );
}

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => channel(Number.parseInt(hex.slice(index, index + 2), 16)));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  ["ink", "paper"],
  ["ink", "surface"],
  ["ink", "surface-sunk"],
  ["ink-muted", "paper"],
  ["ink-muted", "surface"],
  ["ink-muted", "surface-sunk"],
  ["accent-ink", "paper"],
  ["accent-ink", "surface"],
  ["accent-ink", "accent-soft"],
  ["accent-ink", "surface-sunk"],
  ["on-accent", "accent"],
  ["ok", "paper"],
  ["ok", "surface"],
  ["ok", "ok-soft"],
  ["warn", "paper"],
  ["warn", "surface"],
  ["code-ink", "code-bg"],
  ["code-muted", "code-bg"],
  ["code-key", "code-bg"],
  ["code-string", "code-bg"],
];

const CONTROL_PAIRS: [string, string][] = [
  ["control", "paper"],
  ["control", "surface"],
  ["accent", "paper"],
  ["accent", "surface"],
];

test("the site is light only and declares every token the pairs use", () => {
  const all = tokens();
  expect(css).toContain("color-scheme: light");
  for (const name of new Set([...TEXT_PAIRS, ...CONTROL_PAIRS].flat())) {
    expect(all[name]).toBeDefined();
  }
});

test("text pairs reach 4.5 to 1", () => {
  const all = tokens();
  for (const [foreground, background] of TEXT_PAIRS) {
    const ratio = contrast(all[foreground] ?? "", all[background] ?? "");
    expect({ pair: `${foreground} on ${background}`, ok: ratio >= 4.5, ratio: ratio.toFixed(2) }).toMatchObject({
      ok: true,
    });
  }
});

test("control borders and focus colors reach 3 to 1", () => {
  const all = tokens();
  for (const [foreground, background] of CONTROL_PAIRS) {
    const ratio = contrast(all[foreground] ?? "", all[background] ?? "");
    expect({ pair: `${foreground} on ${background}`, ok: ratio >= 3, ratio: ratio.toFixed(2) }).toMatchObject({
      ok: true,
    });
  }
});
