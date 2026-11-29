import type { ProviderEnvironment } from "@marquekey/db/providers";
import type { OutboundHttp } from "../../../infra/outbound-http.ts";

export const FIXTURE_ORIGIN = "derived from the official documentation of the provider, not recorded from a sandbox";

export interface Delivery {
  type: string;
  body: string;
  headers: Record<string, string>;
}

export interface SentRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export interface BuyInput {
  externalRef: string;
  perpetual: boolean;
  email: string;
  quantity?: number;
  token?: string;
  trialDays?: number;
}

export interface SandboxPurchase {
  readonly purchaseRef: string;
  readonly subscriptionId: string | null;
  created(): Delivery[];
  renewed(): Delivery[];
  refunded(full: boolean): Delivery[];
  disputed(): Delivery[] | null;
  canceled(): Delivery[];
  hide(): void;
  show(): void;
}

export interface ProviderSandbox {
  readonly kind: "lemonsqueezy" | "polar";
  readonly sources: readonly string[];
  readonly outbound: OutboundHttp;
  readonly requests: SentRequest[];
  readonly canceledSubscriptions: string[];
  readonly hasTimestamp: boolean;
  readonly webhookSecret: string;
  unavailable: boolean;
  addAccount(environment: ProviderEnvironment): string;
  product(perpetual: boolean): string;
  buy(input: BuyInput): SandboxPurchase;
  resign(delivery: Delivery, options: { secret?: string; at?: Date }): Delivery;
  otherEnvironment(delivery: Delivery): Delivery | null;
}

export function json(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function outboundOf(handle: (request: SentRequest) => Response, requests: SentRequest[]): OutboundHttp {
  const fetch = async (input: string | URL, init?: { method?: string; headers?: HeadersInit; body?: unknown }) => {
    const request: SentRequest = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    await Promise.resolve();
    return handle(request);
  };
  return { fetch } as unknown as OutboundHttp;
}

export function pageOf<T>(rows: T[], page: number, size: number): { slice: T[]; lastPage: number } {
  const lastPage = Math.max(1, Math.ceil(rows.length / size));
  return { slice: rows.slice((page - 1) * size, page * size), lastPage };
}

let serial = Math.floor(Math.random() * 1_000_000) * 1000;

export function nextSerial(): number {
  serial += 1;
  return serial;
}

export function iso(at: Date): string {
  return at.toISOString().replace(/Z$/, "000Z");
}
