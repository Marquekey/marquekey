import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { isSessionExpired } from "./api-error.ts";
import { shouldRetry } from "./retry-policy.ts";

export function createAppQueryClient({
  onSessionExpired,
  isExpired = isSessionExpired,
}: {
  onSessionExpired?: () => void;
  isExpired?: (error: unknown) => boolean;
} = {}) {
  const expire = (error: unknown) => {
    if (onSessionExpired && isExpired(error)) {
      onSessionExpired();
    }
  };
  return new QueryClient({
    queryCache: new QueryCache({ onError: expire }),
    mutationCache: new MutationCache({ onError: expire }),
    defaultOptions: {
      queries: { refetchOnWindowFocus: false, retry: shouldRetry },
      mutations: { gcTime: 0 },
    },
  });
}
