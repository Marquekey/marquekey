import { bootApp, createAppQueryClient } from "@marquekey/ui/boot-app.tsx";
import { createPagesRouter } from "@marquekey/ui/pages-router.tsx";
import { Layout } from "./infra/layout.tsx";
import { startLocale } from "./infra/locales.ts";
import { portalBasepath } from "./infra/mode.ts";
import { pages } from "./infra/pages.ts";
import "./index.css";

const queryClient = createAppQueryClient();
const router = createPagesRouter({ pages, Layout, queryClient, basepath: portalBasepath(window.location.pathname) });

bootApp({ router, queryClient, startLocale });
