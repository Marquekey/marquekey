import type { SnippetKind, SnippetLanguage } from "./add-to-your-app.queries.ts";

const LICENSE_KEY_MARKER = "{{licenseKey}}";

export function kindsFor(language: SnippetLanguage): readonly SnippetKind[] {
  return language === "go" ? ["server", "cli", "desktop"] : ["server", "cli", "desktop", "react"];
}

export function kindFor(language: SnippetLanguage, kind: SnippetKind): SnippetKind {
  return kindsFor(language).includes(kind) ? kind : "server";
}

const QUICKSTART_BASE = "https://docs.marquekey.com/quickstarts";

const QUICKSTARTS: Record<SnippetLanguage, Record<SnippetKind, string>> = {
  typescript: { server: "typescript", cli: "typescript-cli", desktop: "electron", react: "react" },
  go: { server: "go", cli: "go-cli", desktop: "go", react: "go" },
};

export function quickstartUrl(language: SnippetLanguage, kind: SnippetKind): string {
  return `${QUICKSTART_BASE}/${QUICKSTARTS[language][kindFor(language, kind)]}`;
}

export function fillLicenseKey(code: string, licenseKey: string | null): string {
  return licenseKey === null ? code : code.replaceAll(LICENSE_KEY_MARKER, JSON.stringify(licenseKey));
}

export function hasLicenseKeyMarker(code: string): boolean {
  return code.includes(LICENSE_KEY_MARKER);
}

export interface FirstVerify {
  elapsedSeconds: number;
  source: "cloud" | "selfhosted";
}

export function parseFirstVerify(data: string): FirstVerify | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed === "object" && parsed !== null && "elapsedSeconds" in parsed) {
      const { elapsedSeconds } = parsed;
      if (typeof elapsedSeconds === "number" && Number.isFinite(elapsedSeconds)) {
        return { elapsedSeconds, source: "source" in parsed && parsed.source === "cloud" ? "cloud" : "selfhosted" };
      }
    }
  } catch {}
  return null;
}

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

export function elapsedParts(elapsedSeconds: number): { unit: "second" | "minute" | "hour"; value: number } {
  if (elapsedSeconds < SECONDS_PER_MINUTE) {
    return { unit: "second", value: Math.max(1, Math.round(elapsedSeconds)) };
  }
  const minutes = Math.round(elapsedSeconds / SECONDS_PER_MINUTE);
  return minutes < MINUTES_PER_HOUR
    ? { unit: "minute", value: minutes }
    : { unit: "hour", value: Math.round((minutes / MINUTES_PER_HOUR) * 10) / 10 };
}

export function formatElapsed(elapsedSeconds: number, locale: string): string {
  const { unit, value } = elapsedParts(elapsedSeconds);
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
}
