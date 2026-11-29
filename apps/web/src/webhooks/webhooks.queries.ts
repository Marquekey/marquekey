import { EVENTS } from "@marquekey/platform/events";
import { pagedQuery } from "../infra/paged.ts";

export interface Webhook {
  id: string;
  mode: string;
  url: string;
  events: string[];
  productIds: string[] | null;
  active: boolean;
  dualSigningUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Delivery {
  id: string;
  webhookId: string;
  eventId: string;
  eventAction: string | null;
  status: "pending" | "delivered" | "failed" | "dead";
  attempts: number;
  lastResponseCode: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface ListenDelivery {
  id: string;
  target: "cli";
  sessionId: string;
  eventId: string;
  eventAction: string | null;
  status: Delivery["status"];
  attempts: number;
  lastResponseCode: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export const WEBHOOKS_KEY = ["webhooks"] as const;

export const WEBHOOK_EVENTS: string[] = Object.entries(EVENTS)
  .filter(([, entry]) => entry.webhook)
  .map(([name]) => name)
  .sort();

export const webhooksQuery = (mode: string) => pagedQuery<Webhook>([...WEBHOOKS_KEY, "list", mode], "/v1/webhooks");

export const deliveriesQuery = (id: string) =>
  pagedQuery<Delivery>([...WEBHOOKS_KEY, "deliveries", id], `/v1/webhooks/${id}/deliveries?limit=25`);

export const listenDeliveriesQuery = () =>
  pagedQuery<ListenDelivery>([...WEBHOOKS_KEY, "listen-deliveries"], "/v1/dev/listen-deliveries?limit=25");
