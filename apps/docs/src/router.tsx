import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { DocsLayout, NotFound } from "./docs/docs.layout.tsx";
import { FIRST_PAGE } from "./docs/docs.pages.ts";
import { SECTION_ALIASES } from "./docs/docs.sections.ts";
import { DOCS_BASE } from "./infra/api.ts";

const DocsPage = lazyRouteComponent(() => import("./docs/docs.page.tsx"), "DocsPage");

function withPage(page: { preload?: () => Promise<void> | undefined }, component: () => ReactNode) {
  return Object.assign(component, { preload: () => page.preload?.() });
}

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: DocsLayout,
  notFoundComponent: NotFound,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/$", params: { _splat: FIRST_PAGE } });
  },
});

const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "$",
  beforeLoad: ({ params }) => {
    const splat = params._splat ?? "";
    const alias =
      SECTION_ALIASES[splat] ??
      (splat.startsWith("errors/") && splat.includes(".") ? splat.replaceAll(".", "_") : undefined);
    if (alias) {
      throw redirect({ to: "/$", params: { _splat: alias } });
    }
  },
  component: withPage(DocsPage, function Page() {
    const { _splat = "" } = pageRoute.useParams();
    return <DocsPage slug={_splat} />;
  }),
});

export function createDocsRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, pageRoute]),
    basepath: DOCS_BASE.replace(/\/$/, "") || "/",
    context: { queryClient },
    scrollRestoration: true,
  });
}
