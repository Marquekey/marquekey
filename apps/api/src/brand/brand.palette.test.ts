import { expect, test } from "bun:test";
import {
  type BrandColors,
  COLOR_SCHEMES,
  contrastFailures,
  contrastRatio,
  DEFAULT_COLORS,
  deriveBrandPalettes,
  paletteContrasts,
  THEME_TOKENS,
} from "./brand.palette.ts";

const SAMPLES: BrandColors[] = [
  DEFAULT_COLORS,
  {
    light: { primary: "#c2410c", accent: "#fde68a", background: "#fbfaf7", foreground: "#14161c" },
    dark: { primary: "#fb923c", accent: "#3f2d12", background: "#101216", foreground: "#f5f3ee" },
  },
  {
    light: { primary: "#047857", accent: "#d1fae5", background: "#f0fdf4", foreground: "#052e16" },
    dark: { primary: "#34d399", accent: "#064e3b", background: "#022c22", foreground: "#ecfdf5" },
  },
  {
    light: { primary: "#7c3aed", accent: "#ede9fe", background: "#ffffff", foreground: "#1e1b4b" },
    dark: { primary: "#a78bfa", accent: "#2e1065", background: "#1a1033", foreground: "#f5f3ff" },
  },
];

test("the contrast ratio matches the WCAG reference values", () => {
  expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
});

test("a derived palette has every token and meets every contrast pair", () => {
  for (const colors of SAMPLES) {
    expect(contrastFailures(colors)).toEqual([]);
    const palettes = deriveBrandPalettes(colors);
    for (const scheme of COLOR_SCHEMES) {
      const palette = palettes[scheme];
      expect(Object.keys(palette).sort()).toEqual([...THEME_TOKENS].sort());
      const failing = paletteContrasts(palette).filter((pair) => pair.ratio < pair.minimum);
      expect(failing).toEqual([]);
    }
  }
});

test("the brand colors are kept as given", () => {
  const palettes = deriveBrandPalettes(SAMPLES[1] as BrandColors);
  expect(palettes.light).toMatchObject({ primary: "#c2410c", background: "#fbfaf7", foreground: "#14161c" });
  expect(palettes.dark).toMatchObject({ primary: "#fb923c", accent: "#3f2d12" });
});

test("a low contrast text or primary color is reported with a suggestion that passes", () => {
  const weak: BrandColors = {
    ...DEFAULT_COLORS,
    light: { ...DEFAULT_COLORS.light, foreground: "#9ca3af", primary: "#f1f5f9" },
  };
  const failures = contrastFailures(weak);
  expect(failures.map((failure) => `${failure.scheme}:${failure.foreground}`)).toEqual([
    "light:foreground",
    "light:primary",
  ]);
  for (const failure of failures) {
    expect(failure.ratio).toBeLessThan(failure.minimum);
    expect(contrastRatio(failure.suggestion, weak.light.background)).toBeGreaterThanOrEqual(failure.minimum);
  }
});

test("a wide sweep of backgrounds and primaries always derives a passing palette when the input passes", () => {
  const hues = ["#ef4444", "#22c55e", "#3b82f6", "#a855f7", "#eab308", "#06b6d4", "#ec4899"];
  const grounds = ["#ffffff", "#f3f4f6", "#e5e7eb", "#0f172a", "#18181b", "#27272a"];
  for (const primary of hues) {
    for (const background of grounds) {
      const foreground =
        contrastRatio("#000000", background) > contrastRatio("#ffffff", background) ? "#000000" : "#ffffff";
      const scheme = { primary, accent: "#888888", background, foreground };
      const colors: BrandColors = { light: scheme, dark: scheme };
      if (contrastFailures(colors).length > 0) {
        continue;
      }
      const palettes = deriveBrandPalettes(colors);
      for (const name of COLOR_SCHEMES) {
        const failing = paletteContrasts(palettes[name]).filter((pair) => pair.ratio < pair.minimum);
        expect(failing).toEqual([]);
      }
    }
  }
});
