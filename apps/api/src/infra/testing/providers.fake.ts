import type { ProviderKind } from "@marquekey/db/providers";
import {
  type ProviderAccount,
  ProviderApiError,
  type ProviderCatalogItem,
  type ProviderClient,
  type ProviderGateway,
  ProviderSignatureError,
} from "../providers.ts";

export interface FakeProviderAccount {
  account: ProviderAccount;
  catalog: ProviderCatalogItem[];
  canCreateWebhooks: boolean;
}

function isolationAccount(apiKey: string): FakeProviderAccount | undefined {
  if (!apiKey.startsWith("isolation_") && !apiKey.endsWith("_example")) {
    return undefined;
  }
  const environment = apiKey.startsWith("isolation_live_") ? "production" : "sandbox";
  return { account: { label: "Isolation", environment }, catalog: [], canCreateWebhooks: true };
}

export class FakeProviders implements ProviderGateway {
  readonly accounts = new Map<string, FakeProviderAccount>();
  readonly webhooks = new Map<string, string>();
  readonly deletedWebhooks: string[] = [];
  readonly portalUrls = new Map<string, string>();
  readonly calls: { kind: ProviderKind; apiKey: string; method: string }[] = [];
  unavailable = false;
  private sequence = 0;

  addAccount(apiKey: string, account: ProviderAccount, options: Partial<Omit<FakeProviderAccount, "account">> = {}) {
    this.accounts.set(apiKey, { account, catalog: [], canCreateWebhooks: true, ...options });
  }

  client(kind: ProviderKind, apiKey: string): ProviderClient {
    const found = () => {
      if (this.unavailable) {
        throw new ProviderApiError(503, "unavailable");
      }
      const account = this.accounts.get(apiKey) ?? isolationAccount(apiKey);
      if (!account) {
        throw new ProviderApiError(401, "unauthorized");
      }
      return account;
    };
    const run = async <T>(method: string, work: (account: FakeProviderAccount) => T): Promise<T> => {
      this.calls.push({ kind, apiKey, method });
      return work(found());
    };
    return {
      verify: () => {
        throw new ProviderSignatureError("no webhook is signed for this fake");
      },
      purchaseRef: async (object) => object.id,
      fetchCurrent: () => run("fetchCurrent", () => null),
      mapToTerms: () => {
        throw new Error("this fake reads no purchases");
      },
      listRecent: () => run("listRecent", () => []),
      cancelSubscription: () => run("cancelSubscription", () => undefined),
      readAccount: () => run("readAccount", (account) => account.account),
      listCatalog: () => run("listCatalog", (account) => account.catalog),
      createWebhook: (url) =>
        run("createWebhook", (account) => {
          if (!account.canCreateWebhooks) {
            return null;
          }
          this.sequence += 1;
          const id = `wh_${this.sequence}`;
          this.webhooks.set(id, url);
          return { id, secret: `whsec_fake_${this.sequence}` };
        }),
      deleteWebhook: (id) =>
        run("deleteWebhook", () => {
          this.webhooks.delete(id);
          this.deletedWebhooks.push(id);
        }),
      customerPortalUrl: ({ customerId }) => run("customerPortalUrl", () => this.portalUrls.get(customerId) ?? null),
    };
  }
}
