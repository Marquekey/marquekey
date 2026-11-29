import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

function interpolate(strings: TemplateStringsArray, values: unknown[]) {
  return strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, "");
}

i18n.loadAndActivate({ locale: "en", messages: {} });

Object.defineProperty(globalThis, "window", {
  value: { location: { origin: "http://localhost", pathname: "/", search: "", hash: "" } },
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "document", {
  value: { querySelector: () => null },
  configurable: true,
  writable: true,
});

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};

const routerState: { params: Record<string, string>; search: Record<string, string> } = { params: {}, search: {} };

mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => interpolate(strings, values),
    i18n: { _: (descriptor: { message?: string }) => descriptor.message ?? "" },
  }),
}));

mock.module("@lingui/core/macro", () => ({
  msg: (first: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
    Array.isArray(first) ? { message: interpolate(first as unknown as TemplateStringsArray, values) } : first,
  plural: (count: number, forms: Record<string, string>) =>
    (forms[count === 1 ? "one" : "other"] ?? "").replace("#", String(count)),
}));

mock.module("@tanstack/react-router", () => ({
  Link: ({ children, to, params }: { children: ReactNode; to: string; params?: Record<string, string> }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "")}>{children}</a>
  ),
  Navigate: ({ to }: { to: string }) => <span data-navigate={to} />,
  Outlet: () => null,
  useNavigate: () => () => Promise.resolve(),
  useParams: () => routerState.params,
  useSearch: () => routerState.search,
  useLocation: () => ({ pathname: "/" }),
}));

export function render(
  Page: ComponentType,
  options: {
    seed?: (client: QueryClient) => void;
    params?: Record<string, string>;
    search?: Record<string, string>;
  } = {},
) {
  routerState.params = options.params ?? {};
  routerState.search = options.search ?? {};
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  options.seed?.(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}
