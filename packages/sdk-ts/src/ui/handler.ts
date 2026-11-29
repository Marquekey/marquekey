import { sdkError } from "../errors.ts";
import { type LicenseSource, resolveLicense } from "../guard.ts";
import type { CatalogTypes } from "../types.ts";
import { intentOf, MAX_FILE_BYTES, type Outcome, perform } from "./actions.ts";
import { labelsOf, localeFromHeader } from "./labels.ts";
import { type Notice, pickLocale, type Screen, type ScreenOptions, screenOf } from "./model.ts";
import { toHtml } from "./tree.ts";
import { viewOf } from "./view.ts";

export interface LicenseScreenHandlerOptions extends ScreenOptions {
  authorize: (request: Request) => boolean | Promise<boolean>;
}

const MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024;
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src http: https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function headers(extra: Record<string, string>): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": POLICY,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
}

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: headers({ "Content-Type": "text/plain; charset=utf-8" }) });
}

function page(screen: Screen): Response {
  const title = screen.name === "" ? screen.labels.title : `${screen.labels.title} - ${screen.name}`;
  const html = `<!doctype html><html lang="${toHtml(screen.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>${toHtml(title)}</title><style>body{margin:0}</style></head><body>${viewOf(screen, true).map(toHtml).join("")}</body></html>`;
  return new Response(html, { headers: headers({ "Content-Type": "text/html; charset=utf-8" }) });
}

async function boundedBytes(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (request.body === null) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function isSameOrigin(request: Request): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin !== null) {
    try {
      const host = new URL(origin).host;
      return host === url.host || host === request.headers.get("host");
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin" || site === "none";
}

function download(outcome: Outcome): Response | null {
  if (outcome.download === undefined) {
    return null;
  }
  return new Response(outcome.download.text, {
    headers: headers({
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${outcome.download.name}"`,
    }),
  });
}

export function licenseScreenHandler<C extends CatalogTypes = CatalogTypes>(
  license: LicenseSource<C>,
  options: LicenseScreenHandlerOptions,
): (request: Request) => Promise<Response> {
  if (typeof (options as Partial<LicenseScreenHandlerOptions> | undefined)?.authorize !== "function") {
    throw sdkError("ui_authorize_required");
  }
  const { authorize, ...screenOptions } = options;
  const render = (request: Request, notice: Notice | null): Response =>
    page(
      screenOf(
        resolveLicense(license),
        screenOptions,
        localeFromHeader(request.headers.get("accept-language")),
        notice,
      ),
    );

  return async (request) => {
    if (!(await authorize(request))) {
      const locale = pickLocale(screenOptions, localeFromHeader(request.headers.get("accept-language")), undefined);
      return plain(403, labelsOf(locale).forbidden);
    }
    if (request.method === "GET" || request.method === "HEAD") {
      return render(request, null);
    }
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: headers({ Allow: "GET, HEAD, POST" }) });
    }
    if (!isSameOrigin(request)) {
      return plain(403, "Forbidden");
    }
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
      return plain(413, "Payload Too Large");
    }
    const bytes = await boundedBytes(request);
    if (bytes === null) {
      return plain(413, "Payload Too Large");
    }
    const form = await new Response(bytes, { headers: { "content-type": request.headers.get("content-type") ?? "" } })
      .formData()
      .catch(() => null);
    const intent = form === null ? null : intentOf(form);
    if (form === null || intent === null) {
      return plain(400, "Bad Request");
    }
    const current = resolveLicense(license);
    const preferred = localeFromHeader(request.headers.get("accept-language"));
    const outcome = await perform(current, intent, form, screenOf(current, screenOptions, preferred, null));
    return download(outcome) ?? render(request, outcome.notice);
  };
}
