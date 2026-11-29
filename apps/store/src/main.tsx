import { bootApp, createAppQueryClient } from "@marquekey/ui/boot-app.tsx";
import { createPagesRouter } from "@marquekey/ui/pages-router.tsx";
import { Layout } from "./infra/layout.tsx";
import { startLocale } from "./infra/locales.ts";
import { storeBasepath } from "./infra/mode.ts";
import { pages } from "./infra/pages.ts";
import { isStoreSessionLost, returnToSignInWhenSignedOut } from "./infra/session-expiry.ts";
import "./index.css";

const queryClient = createAppQueryClient({
  isExpired: isStoreSessionLost,
  onSessionExpired: () => void returnToSignInWhenSignedOut(queryClient, router),
});
const router = createPagesRouter({ pages, Layout, queryClient, basepath: storeBasepath(window.location.pathname) });

bootApp({ router, queryClient, startLocale });
