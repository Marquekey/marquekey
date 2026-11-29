import { EXAMPLE } from "../infra/example.ts";
import { type LocaleCode, localeByCode } from "../infra/i18n.ts";

export type Term = "monthly" | "semiannual" | "yearly" | "perpetual" | "trial";
export type Mode = "test" | "live";

export type BuilderState = {
  features: readonly string[];
  limits: Readonly<Record<string, number>>;
  term: Term;
  mode: Mode;
};

const ISSUED_AT = 1792627200;

const EXPIRY: Record<Term, number> = {
  monthly: 1795219200,
  semiannual: 1808352000,
  yearly: 1824163200,
  perpetual: 1795219200,
  trial: 1793836800,
};

const TERM_CLAIM: Record<Term, Record<string, string>> = {
  monthly: { kind: "subscription", interval: "P1M" },
  semiannual: { kind: "subscription", interval: "P6M" },
  yearly: { kind: "subscription", interval: "P1Y" },
  perpetual: { kind: "perpetual" },
  trial: { kind: "trial" },
};

export function payloadFor(state: BuilderState): Record<string, unknown> {
  return {
    iss: EXAMPLE.issuer[state.mode],
    aud: EXAMPLE.product,
    sub: EXAMPLE.license,
    mod: state.mode,
    cus: "cus_northwind",
    plan: state.term === "trial" ? "plan_trial" : "plan_business",
    features: state.features,
    limits: state.limits,
    term: TERM_CLAIM[state.term],
    iat: ISSUED_AT,
    exp: EXPIRY[state.term],
    grace: state.term === "trial" ? 0 : 1209600,
  };
}

export const MAX_LIMITS = 64;
export const MAX_FEATURES = 256;
export const MAX_LIMIT_VALUE = 1_000_000_000;
export const NAME_MAX_LENGTH = 128;
const NAME = /^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$/;

export function nameProblem(name: string, taken: readonly string[]): "format" | "taken" | null {
  if (name.length > NAME_MAX_LENGTH || !NAME.test(name)) {
    return "format";
  }
  if (taken.includes(name)) {
    return "taken";
  }
  return null;
}

export function valueProblem(raw: string): boolean {
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    return true;
  }
  return Number(raw) > MAX_LIMIT_VALUE;
}

export function stepFor(value: number): number {
  if (value < 10) {
    return 1;
  }
  return 10 ** (String(Math.floor(value)).length - 1);
}

export type JsonToken = { text: string; kind: "key" | "string" | "number" | "punct" };
export type JsonLine = { tokens: JsonToken[]; signature: string };

function scalarToken(value: unknown): JsonToken {
  if (typeof value === "number") {
    return { text: String(value), kind: "number" };
  }
  return { text: JSON.stringify(value), kind: "string" };
}

function inline(value: unknown): JsonToken[] {
  if (Array.isArray(value)) {
    const tokens: JsonToken[] = [{ text: "[", kind: "punct" }];
    value.forEach((item, index) => {
      if (index > 0) {
        tokens.push({ text: ", ", kind: "punct" });
      }
      tokens.push(scalarToken(item));
    });
    tokens.push({ text: "]", kind: "punct" });
    return tokens;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    const tokens: JsonToken[] = [{ text: "{ ", kind: "punct" }];
    entries.forEach(([key, item], index) => {
      if (index > 0) {
        tokens.push({ text: ", ", kind: "punct" });
      }
      tokens.push({ text: JSON.stringify(key), kind: "key" }, { text: ": ", kind: "punct" }, scalarToken(item));
    });
    tokens.push({ text: " }", kind: "punct" });
    return tokens;
  }
  return [scalarToken(value)];
}

function expands(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 3;
  }
  return value !== null && typeof value === "object" && Object.keys(value).length > 2;
}

export function jsonLines(payload: Record<string, unknown>): JsonLine[] {
  const entries = Object.entries(payload);
  const lines: JsonLine[] = [{ tokens: [{ text: "{", kind: "punct" }], signature: "{" }];
  entries.forEach(([key, value], index) => {
    const comma: JsonToken[] = index < entries.length - 1 ? [{ text: ",", kind: "punct" }] : [];
    const head: JsonToken[] = [
      { text: "  ", kind: "punct" },
      { text: JSON.stringify(key), kind: "key" },
      { text: ": ", kind: "punct" },
    ];
    if (!expands(value)) {
      lines.push({ tokens: [...head, ...inline(value), ...comma], signature: `${key}=${JSON.stringify(value)}` });
      return;
    }
    const isArray = Array.isArray(value);
    lines.push({ tokens: [...head, { text: isArray ? "[" : "{", kind: "punct" }], signature: `${key}:open` });
    const items: [string | null, unknown][] = isArray
      ? value.map((item) => [null, item])
      : Object.entries(value as Record<string, unknown>);
    items.forEach(([name, item], position) => {
      const tokens: JsonToken[] = [{ text: "    ", kind: "punct" }];
      if (name !== null) {
        tokens.push({ text: JSON.stringify(name), kind: "key" }, { text: ": ", kind: "punct" });
      }
      tokens.push(scalarToken(item));
      if (position < items.length - 1) {
        tokens.push({ text: ",", kind: "punct" });
      }
      lines.push({ tokens, signature: `${key}.${name ?? String(item)}=${JSON.stringify(item)}` });
    });
    lines.push({
      tokens: [{ text: "  ", kind: "punct" }, { text: isArray ? "]" : "}", kind: "punct" }, ...comma],
      signature: `${key}:close`,
    });
  });
  lines.push({ tokens: [{ text: "}", kind: "punct" }], signature: "}" });
  return lines;
}

const KEY_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export const KEY_BODY_LENGTH = 43;

export function licenseKey(state: BuilderState): string {
  let seed = 2166136261;
  for (const char of JSON.stringify(payloadFor(state))) {
    seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  let body = "";
  for (let index = 0; index < KEY_BODY_LENGTH; index++) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) >>> 0;
    seed = (seed + 0x9e3779b9) >>> 0;
    body += KEY_ALPHABET[(seed >>> 8) % KEY_ALPHABET.length];
  }
  return `mk_lic_${state.mode}_${body}`;
}

export const FINAL_STATE: BuilderState = {
  features: ["sso", "audit.export", "environments"],
  limits: { seats: 25, instances: 3 },
  term: "yearly",
  mode: "live",
};

export const START_STATE: BuilderState = {
  features: [],
  limits: { seats: 5, instances: 1 },
  term: "monthly",
  mode: "test",
};

export const STORE_STATE: BuilderState = {
  features: ["sso"],
  limits: { seats: 5, instances: 1 },
  term: "monthly",
  mode: "live",
};

export type StorePricing = {
  base: number;
  prices: Readonly<Record<string, number>>;
  includedSeats: number;
  includedInstances: number;
  perSeat: number;
  perInstance: number;
};

export function monthlyPrice(state: BuilderState, store: StorePricing): number {
  const features = state.features.reduce((sum, name) => sum + (store.prices[name] ?? 0), 0);
  const seats = Math.max(0, (state.limits["seats"] ?? 0) - store.includedSeats) * store.perSeat;
  const instances = Math.max(0, (state.limits["instances"] ?? 0) - store.includedInstances) * store.perInstance;
  return store.base + features + seats + instances;
}

export function formatNumber(value: number, locale: LocaleCode): string {
  return new Intl.NumberFormat(localeByCode(locale).numbers).format(value);
}
