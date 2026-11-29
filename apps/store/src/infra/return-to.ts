import { createReturnStore, parseInstance } from "@marquekey/ui/return-store.ts";

const returns = createReturnStore("store.returnTo");
const INSTANCE_KEY = "store.instance";

export { parseInstance };
export const rememberReturn = returns.remember;
export const takeReturn = returns.take;
export const isReturnPending = returns.isPending;

export function rememberInstance(slug: string, value: string | null) {
  try {
    if (value) {
      sessionStorage.setItem(`${INSTANCE_KEY}.${slug}`, value);
    } else {
      sessionStorage.removeItem(`${INSTANCE_KEY}.${slug}`);
    }
  } catch {}
}

export function readInstance(slug: string): string | null {
  try {
    return parseInstance(sessionStorage.getItem(`${INSTANCE_KEY}.${slug}`));
  } catch {
    return null;
  }
}
