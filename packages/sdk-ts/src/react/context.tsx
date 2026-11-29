import { createContext, type ReactNode, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { PublicLicenseState } from "../guard.ts";
import { createLicenseStore, type LicenseSnapshot, type LicenseStatus, type LicenseStore } from "./store.ts";

export interface LicenseValue {
  status: LicenseStatus;
  state: PublicLicenseState["state"];
  features: readonly string[];
  limits: Readonly<Record<string, number>>;
  upgradeUrls: Readonly<Record<string, string>>;
  expiresAt: string | null;
  graceUntil: string | null;
  locale: string | undefined;
  has(feature: string): boolean;
  limit(key: string): number;
  upgradeUrl(feature?: string): string | null;
  refresh(): Promise<void>;
}

export interface LicenseProviderProps {
  source: string;
  initial?: PublicLicenseState;
  events?: string;
  locale?: string;
  fetch?: typeof fetch;
  children?: ReactNode;
}

const LicenseContext = createContext<LicenseValue | null>(null);
const EMPTY: PublicLicenseState = {
  state: "unlicensed",
  features: [],
  limits: {},
  upgradeUrls: {},
  expiresAt: null,
  graceUntil: null,
};
const USABLE = ["valid", "grace", "paused"];
const HTTP_URL = /^https?:\/\//i;

function toValue(snapshot: LicenseSnapshot, store: LicenseStore, locale: string | undefined): LicenseValue {
  const { state, features, limits, upgradeUrls, expiresAt, graceUntil } = snapshot.license ?? EMPTY;
  const usable = USABLE.includes(state);
  return {
    status: snapshot.status,
    state,
    features,
    limits,
    upgradeUrls,
    expiresAt,
    graceUntil,
    locale,
    has: (feature) => usable && features.includes(feature),
    limit: (key) => {
      if (!usable) {
        return 0;
      }
      return Object.hasOwn(limits, key) ? (limits[key] ?? 0) : Number.POSITIVE_INFINITY;
    },
    upgradeUrl: (feature) => {
      const url = (feature === undefined ? undefined : upgradeUrls[feature]) ?? upgradeUrls.default;
      return url !== undefined && HTTP_URL.test(url) ? url : null;
    },
    refresh: () => store.refresh(),
  };
}

export function LicenseProvider({ source, initial, events, locale, fetch: request, children }: LicenseProviderProps) {
  const [store] = useState(() => createLicenseStore({ source, initial, events, fetch: request }));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => store.start(), [store]);
  const value = useMemo(() => toValue(snapshot, store, locale), [snapshot, store, locale]);
  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense(): LicenseValue {
  const value = useContext(LicenseContext);
  if (value === null) {
    throw new Error("useLicense must be used inside a LicenseProvider");
  }
  return value;
}
