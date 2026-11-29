import { pagedQuery } from "../infra/paged.ts";

export const CHAT_PROVIDERS = ["slack", "discord", "teams"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

export interface ChatIntegration {
  id: string;
  mode: string;
  provider: ChatProvider;
  name: string;
  isEnabled: boolean;
  urlHost: string;
  eventTypes: string[];
  errorCode: "webhook_not_found" | "address_not_allowed" | null;
  errorAt: string | null;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatTestResult {
  ok: boolean;
  code: "retry" | "rejected" | "broken" | null;
}

export const CHAT_INTEGRATIONS_KEY = ["chat-integrations"] as const;

export const chatIntegrationsQuery = (mode: string) =>
  pagedQuery<ChatIntegration>([...CHAT_INTEGRATIONS_KEY, "list", mode], "/v1/chat-integrations");
