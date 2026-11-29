import { i18n } from "@lingui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OperationRule, PermissionsCatalog } from "../permissions/permissions.queries.ts";
import { type Me, MeContext, type Role } from "./session.ts";

function interpolate(strings: TemplateStringsArray, values: unknown[]) {
  return strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ""}`, "");
}

i18n.loadAndActivate({ locale: "en", messages: {} });

Object.assign(globalThis, { window: { location: { search: "" } } });

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};

const routerState: { params: Record<string, string>; search: Record<string, unknown> } = { params: {}, search: {} };

mock.module("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
  useLingui: () => ({
    t: (strings: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
      Array.isArray(strings)
        ? interpolate(strings as unknown as TemplateStringsArray, values)
        : (strings as { message: string }).message,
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
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: Record<string, unknown> }) => (
    <a href={search ? `${to}?${new URLSearchParams(Object.entries(search).map(([k, v]) => [k, String(v)]))}` : to}>
      {children}
    </a>
  ),
  Navigate: () => null,
  useNavigate: () => () => Promise.resolve(),
  useParams: () => routerState.params,
  useSearch: () => routerState.search,
  useLocation: () => ({ pathname: "/" }),
}));

mock.module("./reauth.tsx", () => ({
  ReauthProvider: ({ children }: { children: ReactNode }) => children,
  useReauth:
    () =>
    <T,>(action: () => Promise<T>) =>
      action(),
}));

export function render(
  Page: ComponentType,
  options: {
    seed?: (client: QueryClient) => void;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
  } = {},
) {
  routerState.params = options.params ?? {};
  routerState.search = options.search ?? {};
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  options.seed?.(client);
  if (!client.getQueryData(["me"])) {
    seedMe(client);
  }
  if (!client.getQueryData(["permissions"])) {
    seedRules(client);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MeContext value={client.getQueryData<Me>(["me"]) ?? null}>
        <Page />
      </MeContext>
    </QueryClientProvider>,
  );
}

export function infinite<T>(items: T[]) {
  return { pages: [{ data: items, nextCursor: null }], pageParams: [null] };
}

export const ME: Me = {
  user: {
    id: "usr_1",
    email: "owner@example.test",
    name: "Owner",
    locale: null,
    isInstanceOperator: true,
    emailLogin: true,
    twoFactorEnabled: true,
    hasPasskey: false,
    socialAccounts: [],
  },
  session: {
    id: "ses_1",
    kind: "cookie",
    authMethod: "password",
    ssoConnectionId: null,
    secondFactorAt: "2026-10-01T00:00:00Z",
    isSecondFactorDeferred: false,
    vendorId: "ven_1",
  },
  vendors: [
    { membershipId: "mem_1", id: "ven_1", name: "Acme", slug: "acme", role: "owner", resellerId: null, grants: [] },
  ],
};

export function seedMe(client: QueryClient, role: Role = "owner") {
  client.setQueryData(["me"], { ...ME, vendors: [{ ...ME.vendors[0], role }] });
}

export function seedVendorMe(client: QueryClient, vendor: Partial<Me["vendors"][number]>) {
  client.setQueryData(["me"], {
    ...ME,
    user: { ...ME.user, isInstanceOperator: false },
    vendors: [{ ...ME.vendors[0], ...vendor }],
  });
}

export function seedDeferredMe(client: QueryClient, role: Role = "owner") {
  client.setQueryData(["me"], {
    ...ME,
    session: { ...ME.session, secondFactorAt: null, isSecondFactorDeferred: true },
    vendors: [{ ...ME.vendors[0], role }],
  });
}

type RuleRow = [
  string,
  OperationRule["access"],
  OperationRule["writes"],
  string,
  string | null,
  OperationRule["reseller"],
];

const RULE_ROWS: RuleRow[] = [
  ["resellers.create", "write", "mode", "resellers:manage", null, "no"],
  ["resellers.changePlan", "write", "mode", "resellers:manage", null, "no"],
  ["resellers.suspend", "write", "mode", "resellers:govern", null, "no"],
  ["resellers.resume", "write", "mode", "resellers:govern", null, "no"],
  ["resellers.end", "write", "mode", "resellers:govern", null, "no"],
  ["resellers.regenerateExchangeToken", "write", "mode", "resellers:govern", null, "no"],
  ["resellers.installCertificate", "write", "live", "roots:manage", null, "no"],
  ["resellers.createIssuer", "write", "live", "roots:manage", null, "no"],
  ["resellers.revokeIssuer", "write", "live", "roots:manage", null, "no"],
  ["plans.create", "write", "mode", "plans:manage", null, "licensed"],
  ["plans.archive", "write", "mode", "plans:manage", null, "licensed"],
  ["plans.unarchive", "write", "mode", "plans:manage", null, "licensed"],
  ["plans.copyToLive", "write", "live", "plans:manage", null, "no"],
  ["distribution.createSchema", "write", "live", "distribution:manage", null, "no"],
  ["distribution.createBrand", "write", "mode", "distribution:manage", null, "no"],
  ["distribution.updateBrand", "write", "mode", "distribution:manage", null, "no"],
  ["distribution.signBrand", "write", "mode", "distribution:manage", null, "no"],
  ["stripeConnections.list", "read", null, "stripe:manage", "resellers:manage", "yes"],
  ["stripeConnections.create", "write", "mode", "stripe:manage", "resellers:manage", "licensed"],
  ["stripeConnections.reconnect", "write", "mode", "stripe:manage", "resellers:manage", "licensed"],
  ["stripeConnections.test", "write", "mode", "stripe:manage", "resellers:manage", "licensed"],
  ["stripeConnections.delete", "write", "mode", "stripe:manage", "resellers:manage", "licensed"],
  ["stripeConnections.assign", "write", "mode", "stripe:manage", null, "no"],
  ["stripeConnections.unassign", "write", "mode", "stripe:manage", null, "no"],
  ["stripeConnect.start", "read", null, "stripe:manage", null, "no"],
  ["simulator.cancel", "write", "mode", "simulator:run", null, "no"],
  ["settings.list", "read", null, "settings:manage", null, "no"],
  ["notifications.getUnreadCount", "read", null, "notifications:read", null, "yes"],
  ["onboarding.get", "read", null, "onboarding:manage", null, "no"],
  ["brands.update", "write", "live", "brands:manage", null, "licensed"],
  ["brandDomains.create", "write", "live", "brands:manage", null, "licensed"],
  ["apiKeys.create", "write", "mode", "api_keys:manage", null, "licensed"],
  ["apiKeys.revoke", "write", "mode", "api_keys:manage", null, "yes"],
  ["contacts.create", "write", "mode", "customers:manage", null, "licensed"],
  ["customers.update", "write", "mode", "customers:manage", null, "licensed"],
  ["customers.create", "write", "mode", "customers:manage", null, "licensed"],
  ["plans.update", "write", "mode", "plans:manage", null, "licensed"],
  ["webhooks.create", "write", "mode", "webhooks:manage", null, "licensed"],
  ["webhooks.update", "write", "mode", "webhooks:manage", null, "licensed"],
  ["webhooks.delete", "write", "mode", "webhooks:manage", null, "yes"],
  ["webhooks.retryDelivery", "write", "mode", "webhooks:manage", null, "licensed"],
  ["textOverrides.put", "write", "live", "brands:manage", null, "no"],
  ["textOverrides.reset", "write", "live", "brands:manage", null, "no"],
  ["emailTemplates.put", "write", "live", "brands:manage", null, "no"],
  ["emailTemplates.reset", "write", "live", "brands:manage", null, "no"],
  ["emailTemplates.sendTest", "write", "live", "brands:manage", null, "no"],
  ["emailSender.get", "read", null, "brands:manage", null, "no"],
  ["distribution.restoreBrand", "write", "mode", "distribution:manage", null, "no"],
  ["usage.license", "read", null, "events:read", null, "no"],
  ["artifactStorage.get", "read", null, "artifact_storage:manage", null, "no"],
  ["products.list", "read", null, "products:manage", null, "no"],
];

export const RULES: OperationRule[] = RULE_ROWS.map(
  ([operationId, access, writes, permission, resellerPermission, reseller]) => ({
    operationId,
    access,
    writes,
    permission,
    resellerPermission,
    reseller,
  }),
);

export function seedRules(client: QueryClient, operations: OperationRule[] = RULES) {
  const catalog: PermissionsCatalog = {
    roles: [],
    permissions: [],
    scopes: [],
    grantRoles: [],
    grantPresets: [],
    operations,
  };
  client.setQueryData(["permissions"], catalog);
}

interface FetchCall {
  method: string;
  path: string;
  body: unknown;
}

export async function withFetch<T>(responses: Response[], run: () => Promise<T>) {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  const queue = [...responses];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      path,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    return queue.shift() ?? new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    return { result: await run().catch((error: unknown) => error), calls };
  } finally {
    globalThis.fetch = original;
  }
}

export function problem(status: number, code: string) {
  return new Response(JSON.stringify({ code }), { status, headers: { "content-type": "application/problem+json" } });
}

export function reauthSpy() {
  const state = { prompts: 0 };
  const withReauth = async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      if ((error as { code?: string }).code !== "reauth_required") {
        throw error;
      }
      state.prompts += 1;
      return action();
    }
  };
  return { withReauth, state };
}
