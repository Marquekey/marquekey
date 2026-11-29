import { ApiError, isSessionExpired } from "@marquekey/ui/api-error.ts";
import type { QueryClient } from "@tanstack/react-query";
import { meQuery } from "./queries.ts";
import { rememberReturn } from "./return-to.ts";

const SIGN_IN_PATHS: ReadonlySet<string> = new Set(["/sign-in", "/complete-account"]);

export function isStoreSessionLost(error: unknown): boolean {
  return (
    isSessionExpired(error) || (error instanceof ApiError && error.status === 401 && error.code === "invalid_token")
  );
}

export interface SignInRouter {
  state: { location: { pathname: string } };
  navigate: (options: { to: "/sign-in" }) => Promise<void>;
}

export async function returnToSignInWhenSignedOut(queryClient: QueryClient, router: SignInRouter) {
  if (SIGN_IN_PATHS.has(router.state.location.pathname) || !queryClient.getQueryData(meQuery.queryKey)) {
    return;
  }
  const me = await queryClient.fetchQuery({ ...meQuery, staleTime: 0 }).catch(() => undefined);
  if (me !== null) {
    return;
  }
  rememberReturn(`${window.location.pathname}${window.location.search}`);
  await router.navigate({ to: "/sign-in" });
}
