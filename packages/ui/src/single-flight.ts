import { useCallback, useRef } from "react";

export function useSingleFlight(): (run: () => Promise<unknown>) => void {
  const isBusy = useRef(false);
  return useCallback((run) => {
    if (isBusy.current) {
      return;
    }
    isBusy.current = true;
    void run()
      .catch(() => undefined)
      .finally(() => {
        isBusy.current = false;
      });
  }, []);
}
