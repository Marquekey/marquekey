import type { QueryClient } from "@tanstack/react-query";
import { storeBasepath } from "../infra/mode.ts";
import { meQuery } from "../infra/queries.ts";
import { isReturnPending, takeReturn } from "../infra/return-to.ts";
import type { StoreAccount } from "../infra/types.ts";

export function continueAfterSignIn(account: StoreAccount) {
  const target = account.needsProfile ? null : takeReturn();
  const prefix = storeBasepath(window.location.pathname);
  window.location.replace(target ?? `${prefix}${account.needsProfile ? "/complete-account" : "/"}`);
}

function freshAccount(queryClient: QueryClient) {
  return queryClient.fetchQuery({ ...meQuery, staleTime: 0 }).catch(() => null);
}

export async function continueWhenSignedInElsewhere(queryClient: QueryClient) {
  if (!isReturnPending()) {
    return;
  }
  const account = await freshAccount(queryClient);
  if (!account || !isReturnPending()) {
    return;
  }
  continueAfterSignIn(account);
}

export async function continueAfterSocialSignIn(queryClient: QueryClient): Promise<boolean> {
  const account = await freshAccount(queryClient);
  if (!account) {
    return false;
  }
  continueAfterSignIn(account);
  return true;
}
