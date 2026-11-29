import { createReturnStore } from "@marquekey/ui/return-store.ts";

const returns = createReturnStore("portal.returnTo");

export const rememberReturn = returns.remember;
export const takeReturn = returns.take;
