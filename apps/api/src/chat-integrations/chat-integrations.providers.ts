import type { ChatBrokenCode, ChatProvider } from "@marquekey/db/chat-integrations";
import type { NoticeSeverity } from "@marquekey/platform/entries";

export interface ChatContent {
  severity: NoticeSeverity;
  isTest: boolean;
  title: string;
  text: string;
  fields: { label: string; value: string }[];
}

export type ChatOutcome =
  | { kind: "sent" }
  | { kind: "retry"; retryAfterSeconds: number | null; detail: string }
  | { kind: "rejected"; detail: string }
  | { kind: "broken"; code: ChatBrokenCode; detail: string };

interface Provider {
  hostAllowed(host: string): boolean;
  pathAllowed(path: string): boolean;
  body(content: ChatContent): unknown;
  isSent(status: number): boolean;
}

const COLORS: Record<NoticeSeverity, string> = { critical: "#D93025", warning: "#F2A900", info: "#2F80ED" };
const FIELDS_MAX = 20;
const FIELD_VALUE_MAX = 900;
const TEXT_MAX = 3000;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const slackEscape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function headline(content: ChatContent, testPrefix: string): string {
  return `${content.isTest ? testPrefix : ""}${content.title}`;
}

export const TEST_PREFIX = "[Test] ";

const slack: Provider = {
  hostAllowed: (host) => host === "hooks.slack.com",
  pathAllowed: (path) => path.startsWith("/services/") || path.startsWith("/triggers/"),
  body: (content) => ({
    text: slackEscape(headline(content, TEST_PREFIX)),
    attachments: [
      {
        color: COLORS[content.severity],
        text: slackEscape(cut(content.text, TEXT_MAX)),
        fields: content.fields.slice(0, FIELDS_MAX).map((field) => ({
          title: slackEscape(field.label),
          value: slackEscape(cut(field.value, FIELD_VALUE_MAX)),
          short: true,
        })),
      },
    ],
  }),
  isSent: (status) => status === 200,
};

const discord: Provider = {
  hostAllowed: (host) => ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"].includes(host),
  pathAllowed: (path) => path.startsWith("/api/webhooks/"),
  body: (content) => ({
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: cut(headline(content, TEST_PREFIX), 250),
        description: cut(content.text, 4000),
        color: Number.parseInt(COLORS[content.severity].slice(1), 16),
        fields: content.fields.slice(0, FIELDS_MAX).map((field) => ({
          name: cut(field.label, 250) || "-",
          value: cut(field.value, FIELD_VALUE_MAX) || "-",
          inline: true,
        })),
      },
    ],
  }),
  isSent: (status) => status === 200 || status === 204,
};

const TEAMS_COLORS: Record<NoticeSeverity, string> = { critical: "Attention", warning: "Warning", info: "Accent" };

const TEAMS_SUFFIXES = [".webhook.office.com", ".logic.azure.com", ".powerplatform.com", ".office.com"];

const teams: Provider = {
  hostAllowed: (host) => TEAMS_SUFFIXES.some((suffix) => host.endsWith(suffix)),
  pathAllowed: (path) => path.length > 1,
  body: (content) => ({
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              text: headline(content, TEST_PREFIX),
              weight: "Bolder",
              size: "Medium",
              wrap: true,
              color: TEAMS_COLORS[content.severity],
            },
            { type: "TextBlock", text: cut(content.text, TEXT_MAX), wrap: true },
            ...(content.fields.length === 0
              ? []
              : [
                  {
                    type: "FactSet",
                    facts: content.fields
                      .slice(0, FIELDS_MAX)
                      .map((field) => ({ title: field.label, value: cut(field.value, FIELD_VALUE_MAX) })),
                  },
                ]),
          ],
        },
      },
    ],
  }),
  isSent: (status) => status === 200 || status === 202,
};

export const PROVIDERS: Record<ChatProvider, Provider> = { slack, discord, teams };

export function bodyOf(provider: ChatProvider, content: ChatContent): string {
  return JSON.stringify(PROVIDERS[provider].body(content));
}

export function outcomeOf(
  provider: ChatProvider,
  status: number,
  retryAfter: string | null,
  detail: string,
): ChatOutcome {
  if (PROVIDERS[provider].isSent(status)) {
    return { kind: "sent" };
  }
  if (status === 429 || status >= 500 || status === 408) {
    const seconds = Number(retryAfter);
    return {
      kind: "retry",
      retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null,
      detail,
    };
  }
  if (status === 401 || status === 403 || status === 404 || status === 410) {
    return { kind: "broken", code: "webhook_not_found", detail };
  }
  return { kind: "rejected", detail };
}
