import type { Palette, Screen } from "./model.ts";

interface Tokens {
  background: string;
  surface: string;
  foreground: string;
  muted: string;
  line: string;
  ok: string;
  warn: string;
  bad: string;
}

const LIGHT: Tokens = {
  background: "#f6f7f9",
  surface: "#ffffff",
  foreground: "#14171c",
  muted: "#586170",
  line: "#dde1e8",
  ok: "#17703f",
  warn: "#8f5200",
  bad: "#b3261e",
};

const DARK: Tokens = {
  background: "#101318",
  surface: "#171b22",
  foreground: "#eceff3",
  muted: "#9aa4b2",
  line: "#2a303b",
  ok: "#5ccf94",
  warn: "#f0b44c",
  bad: "#ff8f87",
};

function luminance(color: string): number {
  const channel = (start: number) => {
    const value = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function ink(accent: string): string {
  return luminance(accent) > 0.35 ? "#0b0d10" : "#ffffff";
}

function variables(tokens: Tokens, palette: Palette): string {
  const background = palette.background ?? tokens.background;
  const foreground = palette.foreground ?? tokens.foreground;
  const surface = palette.background === null ? tokens.surface : `color-mix(in srgb, ${foreground} 5%, ${background})`;
  const muted = palette.foreground === null ? tokens.muted : `color-mix(in srgb, ${foreground} 68%, ${background})`;
  const line = palette.foreground === null ? tokens.line : `color-mix(in srgb, ${foreground} 16%, ${background})`;
  return [
    `--lic-bg:${background}`,
    `--lic-surface:${surface}`,
    `--lic-fg:${foreground}`,
    `--lic-muted:${muted}`,
    `--lic-line:${line}`,
    `--lic-accent:${palette.accent}`,
    `--lic-accent-ink:${ink(palette.accent)}`,
    `--lic-ok:${tokens.ok}`,
    `--lic-warn:${tokens.warn}`,
    `--lic-bad:${tokens.bad}`,
  ].join(";");
}

const RULES = `
.lic{box-sizing:border-box;margin:0;padding:1.5rem 1rem 3rem;background:var(--lic-bg);color:var(--lic-fg);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%}
.lic *,.lic *::before,.lic *::after{box-sizing:border-box}
.lic--page{min-height:100vh}
.lic-wrap{max-width:40rem;margin:0 auto;display:flex;flex-direction:column;gap:1.5rem}
.lic-head{display:flex;align-items:center;gap:.75rem;min-height:2.5rem}
.lic-logo{display:block;max-height:2.5rem;max-width:12rem;width:auto;height:auto}
.lic-logo-dark{display:none}
.lic-brand{margin:0;font-weight:600}
.lic h1{margin:0;font-size:1.5rem;line-height:1.2;font-weight:650;letter-spacing:-.01em;text-wrap:balance}
.lic h2{margin:0;font-size:1rem;font-weight:600}
.lic p{margin:0}
.lic-notice{padding:.75rem 1rem;border-radius:.5rem;border:1px solid var(--lic-line);border-left-width:4px;background:var(--lic-surface)}
.lic-notice-ok{border-left-color:var(--lic-ok)}
.lic-notice-bad{border-left-color:var(--lic-bad)}
.lic-status{padding:1.25rem 1.25rem 1.25rem 1.5rem;border-radius:.75rem;border:1px solid var(--lic-line);border-left:6px solid var(--tone);background:var(--lic-surface);display:flex;flex-direction:column;gap:.75rem}
.lic-tone-valid{--tone:var(--lic-ok)}
.lic-tone-grace,.lic-tone-paused{--tone:var(--lic-warn)}
.lic-tone-expired{--tone:var(--lic-bad)}
.lic-tone-unlicensed{--tone:var(--lic-muted)}
.lic-state{font-size:1.75rem;line-height:1.15;font-weight:700;letter-spacing:-.02em;color:var(--tone)}
.lic-message{max-width:60ch;text-wrap:pretty}
.lic-actions{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}
.lic-rows{margin:0;display:grid;grid-template-columns:minmax(7rem,max-content) 1fr;border-top:1px solid var(--lic-line)}
.lic-rows dt,.lic-rows dd{margin:0;padding:.625rem 0;border-bottom:1px solid var(--lic-line)}
.lic-rows dt{color:var(--lic-muted);padding-right:1rem}
.lic-rows dd{min-width:0;overflow-wrap:anywhere}
.lic-chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:.5rem}
.lic-chips li{padding:.25rem .625rem;border:1px solid var(--lic-line);border-radius:999px;background:var(--lic-surface);font-size:.875rem;overflow-wrap:anywhere}
.lic-block{display:flex;flex-direction:column;gap:.75rem}
.lic details{border:1px solid var(--lic-line);border-radius:.75rem;background:var(--lic-surface)}
.lic summary{display:flex;align-items:center;min-height:2.75rem;padding:.5rem 1rem;cursor:pointer;font-weight:600;border-radius:.75rem}
.lic details[open]>summary{border-bottom:1px solid var(--lic-line);border-bottom-left-radius:0;border-bottom-right-radius:0}
.lic-body{padding:1rem;display:flex;flex-direction:column;gap:1rem}
.lic-hint{color:var(--lic-muted);font-size:.9375rem}
.lic form{display:flex;flex-direction:column;gap:.75rem;align-items:flex-start}
.lic label{font-weight:500}
.lic-field{display:flex;flex-direction:column;gap:.375rem;width:100%}
.lic input[type=text],.lic select,.lic textarea{width:100%;min-height:2.75rem;padding:.5rem .75rem;border:1px solid var(--lic-line);border-radius:.5rem;background:var(--lic-bg);color:inherit;font:inherit}
.lic input[type=text]{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9375rem}
.lic textarea{min-height:7rem;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.875rem}
.lic input[type=file]{width:100%;font:inherit;padding:.5rem 0}
.lic-btn{display:inline-flex;align-items:center;justify-content:center;min-height:2.75rem;padding:0 1.25rem;border:1px solid var(--lic-accent);border-radius:.5rem;background:var(--lic-accent);color:var(--lic-accent-ink);font:inherit;font-weight:600;text-decoration:none;cursor:pointer;touch-action:manipulation}
.lic-btn-quiet{background:transparent;color:var(--lic-fg);border-color:var(--lic-line)}
.lic-btn-danger{background:transparent;color:var(--lic-bad);border-color:var(--lic-bad)}
.lic-btn:hover{filter:brightness(1.08)}
.lic-btn-quiet:hover,.lic-btn-danger:hover{filter:none;background:color-mix(in srgb,currentColor 8%,transparent)}
.lic a{color:inherit}
.lic a.lic-btn{color:var(--lic-accent-ink)}
.lic a.lic-btn-quiet{color:var(--lic-fg)}
.lic :focus-visible{outline:3px solid var(--lic-accent);outline-offset:2px}
@media (max-width:30rem){.lic-rows{grid-template-columns:1fr}.lic-rows dt{padding-bottom:0;border-bottom:0}.lic-btn{width:100%}.lic-actions{flex-direction:column;align-items:stretch}.lic-state{font-size:1.5rem}}
`;

export function cssOf(screen: Screen): string {
  const dark = `.lic{${variables(DARK, screen.dark)}}.lic-logo-light{display:none}.lic-logo-dark{display:block}`;
  return `.lic{${variables(LIGHT, screen.light)}}${RULES}@media (prefers-color-scheme:dark){${dark}}`;
}
