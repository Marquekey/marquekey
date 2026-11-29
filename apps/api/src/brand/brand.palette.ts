export const THEME_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "muted",
  "muted-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "warning",
  "success",
  "border",
  "input",
  "ring",
  "link",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];
export type Palette = Record<ThemeToken, string>;

export const COLOR_SCHEMES = ["light", "dark"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

const SCHEME_COLOR_KEYS = ["primary", "accent", "background", "foreground"] as const;
export type SchemeColors = Record<(typeof SCHEME_COLOR_KEYS)[number], string>;
export type BrandColors = Record<ColorScheme, SchemeColors>;

export interface ContrastFailure {
  scheme: ColorScheme;
  foreground: ThemeToken;
  background: ThemeToken;
  ratio: number;
  minimum: number;
  criterion: string;
  suggestion: string;
}

export const DEFAULT_COLORS: BrandColors = {
  light: { primary: "#1d4ed8", accent: "#e0e7ff", background: "#ffffff", foreground: "#111827" },
  dark: { primary: "#93c5fd", accent: "#1e293b", background: "#0b1120", foreground: "#f9fafb" },
};

const SIGNAL_COLORS: Record<ColorScheme, Record<"destructive" | "warning" | "success", string>> = {
  light: { destructive: "#d0000a", warning: "#8a5800", success: "#0f7536" },
  dark: { destructive: "#f06a5f", warning: "#f0b100", success: "#4cc38a" },
};

const WHITE = "#ffffff";
const NEAR_BLACK = "#0a0a0a";
const BLACK = "#000000";
const TEXT_MINIMUM = 4.5;
const COMPONENT_MINIMUM = 3;
const LIGHTNESS_STEP = 0.0025;
const HEX = /^#([0-9a-f]{6})$/;

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseHex(value: string): Rgb {
  const match = HEX.exec(value.toLowerCase());
  if (!match?.[1]) {
    throw new Error(`not a #rrggbb color: ${value}`);
  }
  const channel = (at: number) => Number.parseInt(match[1]?.slice(at, at + 2) ?? "00", 16) / 255;
  return { r: channel(0), g: channel(2), b: channel(4) };
}

function toHex(color: Rgb): string {
  const channel = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

function mix(from: string, to: string, amount: number): string {
  const a = parseHex(from);
  const b = parseHex(to);
  const at = (x: number, y: number) => x + (y - x) * amount;
  return toHex({ r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b) });
}

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function fromLinear(channel: number): number {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function luminance(color: Rgb): number {
  return 0.2126 * toLinear(color.r) + 0.7152 * toLinear(color.g) + 0.0722 * toLinear(color.b);
}

export function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(parseHex(foreground)), luminance(parseHex(background))].sort(
    (a, b) => b - a,
  ) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

interface Oklch {
  l: number;
  c: number;
  h: number;
}

function toOklch(hex: string): Oklch {
  const { r, g, b } = parseHex(hex);
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(okA, okB),
    h: Math.atan2(okB, okA),
  };
}

function oklchToLinear(color: Oklch): [number, number, number] {
  const okA = color.c * Math.cos(color.h);
  const okB = color.c * Math.sin(color.h);
  const l = (color.l + 0.3963377774 * okA + 0.2158037573 * okB) ** 3;
  const m = (color.l - 0.1055613458 * okA - 0.0638541728 * okB) ** 3;
  const s = (color.l - 0.0894841775 * okA - 1.291485548 * okB) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isInGamut(channels: [number, number, number]): boolean {
  return channels.every((channel) => channel >= -0.0001 && channel <= 1.0001);
}

function fromOklch(color: Oklch): string {
  let low = 0;
  let high = color.c;
  if (!isInGamut(oklchToLinear(color))) {
    for (let step = 0; step < 24; step++) {
      const middle = (low + high) / 2;
      if (isInGamut(oklchToLinear({ ...color, c: middle }))) {
        low = middle;
      } else {
        high = middle;
      }
    }
    high = low;
  }
  const [r, g, b] = oklchToLinear({ ...color, c: high });
  return toHex({ r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) });
}

function closestLightness(color: string, accept: (candidate: string) => boolean): string | null {
  if (accept(color)) {
    return color;
  }
  const start = toOklch(color);
  for (let step = 1; step * LIGHTNESS_STEP <= 1; step++) {
    const distance = step * LIGHTNESS_STEP;
    for (const lightness of [start.l - distance, start.l + distance]) {
      if (lightness < 0 || lightness > 1) {
        continue;
      }
      const candidate = fromOklch({ ...start, l: lightness });
      if (accept(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function reaches(color: string, backgrounds: string[], minimum: number): boolean {
  return backgrounds.every((background) => contrastRatio(color, background) >= minimum);
}

function worstRatio(color: string, backgrounds: string[]): number {
  return Math.min(...backgrounds.map((background) => contrastRatio(color, background)));
}

function bestOf(candidates: string[], backgrounds: string[]): string {
  return candidates.reduce((best, candidate) =>
    worstRatio(candidate, backgrounds) > worstRatio(best, backgrounds) ? candidate : best,
  );
}

function textOn(background: string, preferred?: string): string {
  const options = [...(preferred ? [preferred] : []), WHITE, NEAR_BLACK, BLACK];
  return options.find((option) => reaches(option, [background], TEXT_MINIMUM)) ?? bestOf(options, [background]);
}

function adjusted(color: string, backgrounds: string[], minimum: number, fallback: string[]): string {
  return (
    closestLightness(color, (candidate) => reaches(candidate, backgrounds, minimum)) ?? bestOf(fallback, backgrounds)
  );
}

function derivePalette(colors: SchemeColors, scheme: ColorScheme): Palette {
  const background = colors.background.toLowerCase();
  const foreground = colors.foreground.toLowerCase();
  const primary = colors.primary.toLowerCase();
  const accent = colors.accent.toLowerCase();
  const card = mix(background, foreground, 0.04);
  const muted = mix(background, foreground, 0.08);
  const secondary = mix(background, foreground, 0.12);
  const surfaces = [background, card, muted];
  const extremes = [foreground, WHITE, NEAR_BLACK, BLACK];
  let mutedForeground = foreground;
  for (let amount = 0.35; amount >= 0; amount -= 0.05) {
    const candidate = mix(foreground, background, amount);
    if (reaches(candidate, surfaces, TEXT_MINIMUM)) {
      mutedForeground = candidate;
      break;
    }
  }
  let input = bestOf(extremes, [background, card]);
  for (let amount = 0.45; amount <= 1; amount += 0.05) {
    const candidate = mix(background, foreground, amount);
    if (reaches(candidate, [background, card], COMPONENT_MINIMUM)) {
      input = candidate;
      break;
    }
  }
  const signal = (token: "destructive" | "warning" | "success") =>
    adjusted(SIGNAL_COLORS[scheme][token], [background, card], TEXT_MINIMUM, extremes);
  const destructive = signal("destructive");
  return {
    background,
    foreground,
    card,
    "card-foreground": textOn(card, foreground),
    muted,
    "muted-foreground": mutedForeground,
    primary,
    "primary-foreground": textOn(primary),
    secondary,
    "secondary-foreground": textOn(secondary, foreground),
    accent,
    "accent-foreground": textOn(accent, foreground),
    destructive,
    "destructive-foreground": textOn(destructive),
    warning: signal("warning"),
    success: signal("success"),
    border: mix(background, foreground, 0.16),
    input,
    ring: adjusted(primary, surfaces, COMPONENT_MINIMUM, [primary, ...extremes]),
    link: adjusted(primary, [background, card], TEXT_MINIMUM, extremes),
  };
}

export function contrastFailures(colors: BrandColors): ContrastFailure[] {
  return COLOR_SCHEMES.flatMap((scheme) => {
    const { background, foreground, primary } = colors[scheme];
    const pairs = [
      { token: "foreground", color: foreground, minimum: TEXT_MINIMUM, criterion: "1.4.3" },
      { token: "primary", color: primary, minimum: COMPONENT_MINIMUM, criterion: "1.4.11" },
    ] as const;
    return pairs.flatMap(({ token, color, minimum, criterion }) => {
      const ratio = contrastRatio(color, background);
      if (ratio >= minimum) {
        return [];
      }
      const suggestion = adjusted(color, [background], minimum, [WHITE, BLACK]);
      return [{ scheme, foreground: token, background: "background" as const, ratio, minimum, criterion, suggestion }];
    });
  });
}

export function deriveBrandPalettes(colors: BrandColors): Record<ColorScheme, Palette> {
  return { light: derivePalette(colors.light, "light"), dark: derivePalette(colors.dark, "dark") };
}

export function paletteContrasts(
  palette: Palette,
): { foreground: ThemeToken; background: ThemeToken; ratio: number; minimum: number }[] {
  return CONTRAST_PAIRS.flatMap(([foreground, backgrounds, minimum]) =>
    backgrounds.map((background) => ({
      foreground,
      background,
      minimum,
      ratio: contrastRatio(palette[foreground], palette[background]),
    })),
  );
}

const CONTRAST_PAIRS: readonly (readonly [ThemeToken, readonly ThemeToken[], number])[] = [
  ["foreground", ["background", "card"], TEXT_MINIMUM],
  ["card-foreground", ["card"], TEXT_MINIMUM],
  ["muted-foreground", ["background", "muted", "card"], TEXT_MINIMUM],
  ["primary-foreground", ["primary"], TEXT_MINIMUM],
  ["secondary-foreground", ["secondary"], TEXT_MINIMUM],
  ["accent-foreground", ["accent"], TEXT_MINIMUM],
  ["destructive-foreground", ["destructive"], TEXT_MINIMUM],
  ["destructive", ["background", "card"], TEXT_MINIMUM],
  ["link", ["background", "card"], TEXT_MINIMUM],
  ["warning", ["background", "card"], TEXT_MINIMUM],
  ["success", ["background", "card"], TEXT_MINIMUM],
  ["primary", ["background"], COMPONENT_MINIMUM],
  ["ring", ["background", "card", "muted"], COMPONENT_MINIMUM],
  ["input", ["background", "card"], COMPONENT_MINIMUM],
];
