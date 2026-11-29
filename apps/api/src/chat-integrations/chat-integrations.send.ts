import type { chatIntegrations } from "@marquekey/db/chat-integrations";
import type { Deps } from "../infra/context.ts";
import { SecretUnavailableError } from "../infra/crypto.ts";
import { failureOf } from "../infra/errors.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { readSettings } from "../infra/settings.ts";
import { bodyOf, type ChatContent, type ChatOutcome, outcomeOf } from "./chat-integrations.providers.ts";

const DETAIL_MAX = 200;
const RESPONSE_MAX_BYTES = 64 * 1024;

export function chatUrlAad(row: Pick<typeof chatIntegrations.$inferSelect, "id" | "vendorId" | "mode">): string {
  return `chat-integrations:${row.vendorId}:${row.mode}:${row.id}`;
}

export async function sendChat(
  deps: Deps,
  row: typeof chatIntegrations.$inferSelect,
  content: ChatContent,
): Promise<ChatOutcome> {
  const settings = await readSettings(deps.db, ["chat.timeoutSeconds", "webhooks.allowPrivateTargets"]);
  try {
    const url = await deps.secrets.open(deps.db, { vendorId: row.vendorId }, row.urlEnc, chatUrlAad(row));
    const response = await deps.outbound.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyOf(row.provider, content),
      redirect: "manual",
      maxRedirects: 0,
      timeoutMs: settings["chat.timeoutSeconds"] * 1000,
      maxBytes: RESPONSE_MAX_BYTES,
      allowPrivate: settings["webhooks.allowPrivateTargets"],
      allowHttp: settings["webhooks.allowPrivateTargets"],
    });
    return outcomeOf(row.provider, response.status, response.headers.get("retry-after"), `http_${response.status}`);
  } catch (error) {
    if (error instanceof OutboundError) {
      const detail = error.message.slice(0, DETAIL_MAX);
      return error.code === "address_not_allowed"
        ? { kind: "broken", code: "address_not_allowed", detail }
        : { kind: "retry", retryAfterSeconds: null, detail };
    }
    if (error instanceof SecretUnavailableError) {
      return { kind: "retry", retryAfterSeconds: null, detail: "secret_unavailable" };
    }
    deps.log("chat.send_failed", { integrationId: row.id, ...failureOf(error) });
    return { kind: "retry", retryAfterSeconds: null, detail: "internal_error" };
  }
}
