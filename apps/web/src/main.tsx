import { bootApp, createAppQueryClient } from "@marquekey/ui/boot-app.tsx";
import { createPagesRouter } from "@marquekey/ui/pages-router.tsx";
import { goToSsoWhenRequired } from "./enterprise/sso/sso.queries.ts";
import { Layout } from "./infra/layout.tsx";
import { startLocale } from "./infra/locales.ts";
import { modeStore, resetQueriesOnModeChange } from "./infra/mode.ts";
import { pages } from "./infra/pages.ts";
import { returnToLogin } from "./infra/session-expiry.ts";
import "./index.css";

const queryClient = createAppQueryClient({ onSessionExpired: () => void returnToLogin(router) });
resetQueriesOnModeChange(modeStore, queryClient);
goToSsoWhenRequired(queryClient);
const router = createPagesRouter({ pages, Layout, queryClient });

bootApp({ router, queryClient, startLocale });
