import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

function interpolate(strings: TemplateStringsArray, values: unknown[]) {
  return strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, "");
}

i18n.loadAndActivate({ locale: "en", messages: {} });

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};

const routerState: { params: Record<string, string> } = { params: {} };

mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => interpolate(strings, values),
    i18n: { locale: "en", _: (descriptor: { message?: string }) => descriptor.message ?? "" },
  }),
}));

mock.module("@lingui/core/macro", () => ({
  msg: (first: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
    Array.isArray(first) ? { message: interpolate(first as unknown as TemplateStringsArray, values) } : first,
  plural: (count: number, forms: Record<string, string>) =>
    (forms[count === 1 ? "one" : "other"] ?? "").replace("#", String(count)),
}));

mock.module("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => () => Promise.resolve(),
  useParams: () => routerState.params,
}));

export function render(
  Page: ComponentType,
  options: { seed?: (client: QueryClient) => void; params?: Record<string, string> } = {},
) {
  routerState.params = options.params ?? {};
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  options.seed?.(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}

export function elementOf(html: string, tag: string, text: string) {
  const pattern = new RegExp(`<${tag}\\b[^>]*>(?:(?!</${tag}>).)*${text}(?:(?!</${tag}>).)*</${tag}>`, "s");
  return pattern.exec(html)?.[0] ?? "";
}
