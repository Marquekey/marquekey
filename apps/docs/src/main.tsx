import "./infra/zod.ts";
import { bootApp, createAppQueryClient } from "@marquekey/ui/boot-app.tsx";
import { navQuery } from "./docs/docs.content.ts";
import { readDocsLocale } from "./docs/docs.locale.ts";
import { startLocale } from "./infra/locales.ts";
import { createDocsRouter } from "./router.tsx";
import "./index.css";

const queryClient = createAppQueryClient();
const router = createDocsRouter(queryClient);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

bootApp({
  router,
  queryClient,
  startLocale: async () => {
    const locale = readDocsLocale();
    await Promise.all([startLocale(locale), queryClient.prefetchQuery(navQuery(locale))]);
  },
});
