import { serverUrlSchema } from "../config.ts";
import { MarquekeyError } from "../errors.ts";
import { POOL_EXHAUSTED } from "../floating.ts";
import { sdkMessage } from "../messages/index.ts";
import { fillPlaceholders as fill } from "../messages/text.ts";
import type { CatalogTypes, License, OfflineRequestKind } from "../types.ts";
import type { Labels } from "./labels.ts";
import { type Notice, type Screen, tidy } from "./model.ts";

export const MAX_FILE_BYTES = 1024 * 1024;
const REQUEST_FILE = "license-request.txt";

export type Intent = "activate" | "deactivate" | "request" | "install" | "takeover" | "server";

export interface Outcome {
  notice: Notice;
  download?: { name: string; text: string };
}

const INTENTS: readonly string[] = ["activate", "deactivate", "request", "install", "takeover", "server"];
const KINDS: readonly string[] = ["activation", "refresh", "deactivation"];

export function intentOf(form: FormData): Intent | null {
  const intent = form.get("intent");
  return typeof intent === "string" && INTENTS.includes(intent) ? (intent as Intent) : null;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

async function bundleOf(form: FormData): Promise<string> {
  const file = form.get("file");
  if (file !== null && typeof file !== "string" && file.size > 0) {
    return file.size > MAX_FILE_BYTES ? "" : (await file.text()).trim();
  }
  return text(form, "bundle");
}

function failure(screen: Screen, error: unknown): Notice {
  if (!(error instanceof MarquekeyError)) {
    throw error;
  }
  if (error.code === POOL_EXHAUSTED) {
    return {
      tone: "bad",
      text: tidy(fill(screen.labels.floating.poolExhausted, { upgradeUrl: screen.upgradeUrl ?? "" })),
    };
  }
  const message = sdkMessage(error.code, screen.locale, {
    vendorName: screen.name,
    supportUrl: screen.supportUrl ?? screen.portalUrl ?? "",
    portalUrl: screen.portalUrl ?? "",
    upgradeUrl: screen.upgradeUrl ?? "",
  });
  return { tone: "bad", text: message === undefined ? screen.labels.failed : tidy(message) };
}

async function saveServer<C extends CatalogTypes>(
  license: License<C>,
  server: string,
  screen: Screen,
): Promise<Outcome> {
  if (server !== "" && !serverUrlSchema().safeParse(server).success) {
    return { notice: { tone: "bad", text: screen.labels.serverInvalid } };
  }
  await license.setServer(server === "" ? null : server);
  return { notice: { tone: "ok", text: screen.labels.done.server } };
}

export async function perform<C extends CatalogTypes>(
  license: License<C>,
  intent: Intent,
  form: FormData,
  screen: Screen,
): Promise<Outcome> {
  const { labels } = screen;
  const ok = (key: keyof Labels["done"]): Outcome => ({ notice: { tone: "ok", text: labels.done[key] } });
  try {
    if (intent === "activate") {
      const key = text(form, "key");
      if (key === "") {
        return { notice: { tone: "bad", text: labels.keyRequired } };
      }
      await license.activate(key);
      return ok("activate");
    }
    if (intent === "server") {
      return await saveServer(license, text(form, "server"), screen);
    }
    if (intent === "deactivate") {
      await license.deactivate();
      return ok("deactivate");
    }
    if (intent === "takeover") {
      await license.confirmTakeover();
      return ok("takeover");
    }
    if (intent === "install") {
      const bundle = await bundleOf(form);
      if (bundle === "") {
        return { notice: { tone: "bad", text: labels.bundleRequired } };
      }
      await license.installBundle(bundle);
      return ok("install");
    }
    const kind = text(form, "kind");
    if (!KINDS.includes(kind)) {
      return { notice: { tone: "bad", text: labels.failed } };
    }
    const key = text(form, "key");
    if (kind === "activation" && key === "") {
      return { notice: { tone: "bad", text: labels.keyRequired } };
    }
    const request = await license.offlineRequest(kind as OfflineRequestKind, kind === "activation" ? { key } : {});
    return { ...ok("request"), download: { name: REQUEST_FILE, text: request } };
  } catch (error) {
    return { notice: failure(screen, error) };
  }
}
