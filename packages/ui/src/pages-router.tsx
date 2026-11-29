import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter } from "@tanstack/react-router";
import type { FunctionComponent } from "react";
import type { DiscoveredPage, PageModule } from "./page-modules.ts";

interface RouterContext {
  queryClient: QueryClient;
}

export function createPagesRouter<M extends PageModule>({
  pages,
  Layout,
  basepath = import.meta.env.BASE_URL.replace(/\/$/, ""),
  queryClient,
}: {
  pages: DiscoveredPage<M>[];
  Layout: FunctionComponent;
  basepath?: string;
  queryClient: QueryClient;
}) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Layout });
  const pageRoutes = pages.map((page) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: page.path,
      component: page.module.Page,
      validateSearch: page.module.validateSearch,
    }),
  );
  return createRouter({ routeTree: rootRoute.addChildren(pageRoutes), basepath, context: { queryClient } });
}
