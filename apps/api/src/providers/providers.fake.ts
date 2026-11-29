import { createHash, createHmac } from "node:crypto";
import type { ProviderKind } from "@marquekey/db/providers";
import { timingSafeEqual } from "../infra/encoding.ts";
import {
  type ProviderClient,
  type ProviderObject,
  type ProviderPurchaseTerms,
  ProviderSignatureError,
  type ProviderWebhookEvent,
  type ProviderWebhookRequest,
} from "../infra/providers.ts";
import { FakeProviders } from "../infra/testing/providers.fake.ts";

const SIGNATURE_HEADER = "x-fake-signature";
const TOLERANCE_SECONDS = 300;

export interface FakeEventBody {
  id?: string;
  type: string;
  environment?: ProviderWebhookEvent["environment"];
  object: ProviderObject | null;
}

export type FakePurchase = ProviderPurchaseTerms & { purchaseRef: string };

function signatureOf(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

function assertSigned(request: ProviderWebhookRequest) {
  const parts = new Map(
    (request.header(SIGNATURE_HEADER) ?? "").split(",").map((part) => part.split("=") as [string, string]),
  );
  const timestamp = Number(parts.get("t"));
  const isFresh = Math.abs(request.now.getTime() / 1000 - timestamp) <= TOLERANCE_SECONDS;
  if (!isFresh || !timingSafeEqual(parts.get("v1") ?? "", signatureOf(request.secret, timestamp, request.body))) {
    throw new ProviderSignatureError("the signature does not match");
  }
}

export class FakeProviderWorld extends FakeProviders {
  readonly purchases = new Map<string, FakePurchase>();
  readonly unreadable = new Set<string>();
  readonly canceledSubscriptions: string[] = [];
  listRecentError: Error | null = null;
  reads = 0;

  override client(kind: ProviderKind, apiKey: string): ProviderClient {
    const base = super.client(kind, apiKey);
    return {
      ...base,
      verify: (request) => {
        assertSigned(request);
        const parsed = JSON.parse(request.body) as FakeEventBody;
        return {
          eventId: parsed.id ?? createHash("sha256").update(request.body).digest("hex"),
          type: parsed.type,
          environment: parsed.environment ?? null,
          object: parsed.object,
        };
      },
      purchaseRef: async (object) => this.refOf(object),
      fetchCurrent: async (object) => {
        this.reads += 1;
        await Promise.resolve();
        if (this.unavailable || this.unreadable.has(object.id)) {
          throw new Error("the provider did not answer");
        }
        return this.purchases.get(this.refOf(object)) ?? null;
      },
      mapToTerms: (current) => current as FakePurchase,
      listRecent: async (since) => {
        if (this.listRecentError) {
          throw this.listRecentError;
        }
        return [...this.purchases.values()]
          .filter((purchase) => purchase.purchasedAt >= since)
          .map((purchase) => ({ kind: "purchase", id: purchase.purchaseRef }));
      },
      cancelSubscription: async (id) => {
        this.canceledSubscriptions.push(id);
      },
    };
  }

  private refOf(object: ProviderObject): string {
    return object.id.split("/")[0] ?? object.id;
  }

  put(purchase: FakePurchase) {
    this.purchases.set(purchase.purchaseRef, purchase);
    return purchase;
  }

  change(purchaseRef: string, patch: Partial<FakePurchase>) {
    const current = this.purchases.get(purchaseRef);
    if (!current) {
      throw new Error(`no purchase ${purchaseRef}`);
    }
    return this.put({ ...current, ...patch });
  }

  signed(secret: string, event: FakeEventBody, at: Date) {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(at.getTime() / 1000);
    return { body, headers: { [SIGNATURE_HEADER]: `t=${timestamp},v1=${signatureOf(secret, timestamp, body)}` } };
  }
}
