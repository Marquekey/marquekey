import { modeSchema } from "@marquekey/contracts/primitives";
import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

const MODE_KEY = "mode";
const DEFAULT_MODE: Mode = "test";

type ModeStorage = Pick<Storage, "getItem" | "setItem">;

export function createModeStore(storage: ModeStorage | null) {
  const listeners = new Set<() => void>();
  let current: Mode = DEFAULT_MODE;
  try {
    const stored = modeSchema.safeParse(storage?.getItem(MODE_KEY));
    if (stored.success) {
      current = stored.data;
    }
  } catch {}
  return {
    get: () => current,
    set(mode: Mode) {
      if (mode === current) {
        return;
      }
      current = mode;
      try {
        storage?.setItem(MODE_KEY, mode);
      } catch {}
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function browserSessionStorage(): ModeStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export const modeStore = createModeStore(browserSessionStorage());

export function currentMode(): Mode {
  return modeStore.get();
}

export function useMode(): [Mode, (mode: Mode) => void] {
  const mode = useSyncExternalStore(modeStore.subscribe, modeStore.get, modeStore.get);
  return [mode, modeStore.set];
}

const KEPT_ON_MODE_CHANGE = new Set(["me", "locales", "environments"]);

export function resetQueriesOnModeChange(store: Pick<typeof modeStore, "subscribe">, queryClient: QueryClient) {
  return store.subscribe(() => {
    void queryClient.resetQueries({ predicate: (query) => !KEPT_ON_MODE_CHANGE.has(String(query.queryKey[0])) });
  });
}
