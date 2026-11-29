import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type AnyRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyStoredColorScheme } from "./color-scheme.tsx";
import { createAppQueryClient } from "./query-client.ts";
import { showStartFailed } from "./start-failed.ts";

export function bootApp({
  router,
  queryClient,
  startLocale,
}: {
  router: AnyRouter;
  queryClient: QueryClient;
  startLocale: () => Promise<void>;
}) {
  applyStoredColorScheme();
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("missing #root");
  }
  startLocale()
    .then(() => {
      createRoot(root).render(
        <StrictMode>
          <I18nProvider i18n={i18n}>
            <QueryClientProvider client={queryClient}>
              <RouterProvider router={router} />
            </QueryClientProvider>
          </I18nProvider>
        </StrictMode>,
      );
    })
    .catch((error: unknown) => showStartFailed(root, error));
}

export { createAppQueryClient };
