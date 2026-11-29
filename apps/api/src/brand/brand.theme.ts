import { COLOR_SCHEMES, THEME_TOKENS } from "./brand.palette.ts";
import { CUSTOM_FONT_FAMILY, FONT_STACKS, type ResolvedBrand } from "./brand.service.ts";

const FONT_URL = "/brand/assets/font";

export function renderThemeCss(brand: ResolvedBrand): string {
  const hasFont = brand.font === "custom" && brand.assets.font_woff2 !== null;
  const fontFace = hasFont
    ? `@font-face{font-family:"${CUSTOM_FONT_FAMILY}";src:url("${FONT_URL}?v=${brand.assets.font_woff2?.sha256.slice(0, 12)}") format("woff2");font-display:swap}\n`
    : "";
  const stack = hasFont
    ? `"${CUSTOM_FONT_FAMILY}", ${FONT_STACKS.system}`
    : FONT_STACKS[brand.font === "custom" ? "inter" : brand.font];
  const blocks = COLOR_SCHEMES.map((scheme) => {
    const tokens = THEME_TOKENS.map((token) => `--${token}:${brand.palettes[scheme][token]}`).join(";");
    const target = scheme === "light" ? `:root,[data-color-scheme="light"]` : `[data-color-scheme="dark"]`;
    return `${target}{color-scheme:${scheme};${tokens};--radius:${brand.radius / 16}rem;--font-sans:${stack}}`;
  });
  return `${fontFace}${blocks.join("\n")}\n`;
}
