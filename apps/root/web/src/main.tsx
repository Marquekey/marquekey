import { bootApp, createAppQueryClient } from "@marquekey/ui/boot-app.tsx";
import { createPagesRouter } from "@marquekey/ui/pages-router.tsx";
import { Layout } from "./infra/layout.tsx";
import { startLocale } from "./infra/locales.ts";
import { pages } from "./infra/pages.ts";
import { sessionQuery } from "./infra/queries.ts";
import "./index.css";

const queryClient = createAppQueryClient({
  onSessionExpired: () => {
    if (queryClient.getQueryState(sessionQuery.queryKey)?.status !== "error") {
      queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey });
    }
  },
});
const router = createPagesRouter({ pages, Layout, queryClient });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

bootApp({ router, queryClient, startLocale });
