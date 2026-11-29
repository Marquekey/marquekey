import { productHosts } from "@marquekey/db/product-hosts";
import { STORE_SOCIAL_PROVIDERS, type StoreSocialProvider, storeSocialProviders } from "@marquekey/db/store-users";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { TEST_PATH } from "../infra/host-routing.ts";

type ProviderRow = typeof storeSocialProviders.$inferSelect;

export const STORE_CALLBACK_PATH = "/v1/store/auth/callback";

export function secretAad(vendorId: string, provider: StoreSocialProvider): string {
  return `store_social_providers:${vendorId}:${provider}`;
}

function byProvider(vendorId: string, provider: StoreSocialProvider) {
  return and(eq(storeSocialProviders.vendorId, vendorId), eq(storeSocialProviders.provider, provider));
}

export async function enabledProviderCredentials(
  deps: Pick<Deps, "db" | "secrets">,
  vendorId: string,
  provider: StoreSocialProvider,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const [row] = await deps.db
    .select()
    .from(storeSocialProviders)
    .where(and(byProvider(vendorId, provider), eq(storeSocialProviders.enabled, true)));
  if (!row) {
    return null;
  }
  return {
    clientId: row.clientId,
    clientSecret: await deps.secrets.open(deps.db, { vendorId }, row.clientSecretEnc, secretAad(vendorId, provider)),
  };
}

export async function enabledProviders(deps: Pick<Deps, "db">, vendorId: string): Promise<StoreSocialProvider[]> {
  const rows = await deps.db
    .select({ provider: storeSocialProviders.provider })
    .from(storeSocialProviders)
    .where(and(eq(storeSocialProviders.vendorId, vendorId), eq(storeSocialProviders.enabled, true)))
    .orderBy(asc(storeSocialProviders.provider));
  return rows.map((row) => row.provider);
}

async function callbackUrls(deps: Pick<Deps, "db" | "config">, vendorId: string, provider: StoreSocialProvider) {
  const protocol = new URL(deps.config.MARQUEKEY_PUBLIC_URL).protocol;
  const rows = await deps.db
    .selectDistinct({ host: productHosts.host, mode: productHosts.mode })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, vendorId),
        isNotNull(productHosts.verifiedAt),
        isNull(productHosts.retiredAt),
        ne(productHosts.source, "external"),
      ),
    )
    .orderBy(asc(productHosts.host));
  return rows.flatMap((row) =>
    (row.mode === null ? ["", TEST_PATH] : [""]).map(
      (prefix) => `${protocol}//${row.host}${prefix}${STORE_CALLBACK_PATH}/${provider}`,
    ),
  );
}

async function providerView(
  deps: Pick<Deps, "db" | "config">,
  vendorId: string,
  provider: StoreSocialProvider,
  row: ProviderRow | undefined,
) {
  return {
    provider,
    clientId: row?.clientId ?? null,
    isConfigured: row !== undefined,
    enabled: row?.enabled ?? false,
    redirectUrls: await callbackUrls(deps, vendorId, provider),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function listStoreSocialProviders(deps: Deps, principal: Principal) {
  const rows = await deps.db
    .select()
    .from(storeSocialProviders)
    .where(eq(storeSocialProviders.vendorId, principal.vendorId));
  return {
    providers: await Promise.all(
      STORE_SOCIAL_PROVIDERS.map((provider) =>
        providerView(
          deps,
          principal.vendorId,
          provider,
          rows.find((row) => row.provider === provider),
        ),
      ),
    ),
  };
}

export async function updateStoreSocialProvider(
  deps: Deps,
  principal: Principal,
  provider: StoreSocialProvider,
  input: { clientId: string; clientSecret?: string | undefined; enabled: boolean },
) {
  const { vendorId } = principal;
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const [current] = await tx.select().from(storeSocialProviders).where(byProvider(vendorId, provider)).for("update");
    const sealed = input.clientSecret
      ? await deps.secrets.seal(tx, { vendorId }, input.clientSecret, secretAad(vendorId, provider))
      : null;
    const clientSecretEnc = sealed ?? current?.clientSecretEnc;
    if (!clientSecretEnc) {
      throw new AppError(
        "invalid_request",
        defineMessage("clientSecret: enter the client secret of the OAuth app"),
        {},
        { setting: "clientSecret" },
      );
    }
    const values = { clientId: input.clientId, clientSecretEnc, enabled: input.enabled, updatedAt: now };
    const [saved] = await tx
      .insert(storeSocialProviders)
      .values({ vendorId, provider, ...values })
      .onConflictDoUpdate({ target: [storeSocialProviders.vendorId, storeSocialProviders.provider], set: values })
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "store_social_provider.updated",
      vendorId,
      at: now,
      data: { provider, enabled: input.enabled, secretChanged: sealed !== null },
    });
    return saved;
  });
  return providerView(deps, vendorId, provider, row);
}

export async function removeStoreSocialProvider(deps: Deps, principal: Principal, provider: StoreSocialProvider) {
  const { vendorId } = principal;
  await deps.db.transaction(async (tx) => {
    const removed = await tx
      .delete(storeSocialProviders)
      .where(byProvider(vendorId, provider))
      .returning({ provider: storeSocialProviders.provider });
    if (removed.length > 0) {
      await recordForPrincipal(tx, principal, {
        action: "store_social_provider.removed",
        vendorId,
        at: deps.now(),
        data: { provider },
      });
    }
  });
  return providerView(deps, vendorId, provider, undefined);
}
