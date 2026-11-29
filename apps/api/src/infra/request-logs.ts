import type { CredentialKind } from "@marquekey/contracts/primitives";
import { SETTINGS } from "@marquekey/platform/settings";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./context.ts";
import { AppError } from "./errors.ts";
import { instanceSetting } from "./settings.ts";

export interface RequestLogEntry {
  requestId: string;
  vendorId: string;
  resellerId: string | null;
  licenseId: string | null;
  productId: string | null;
  instanceJkt: string | null;
  mode: string;
  at: Date;
  method: string;
  route: string;
  path: string;
  status: number;
  code: string | null;
  durationMs: number;
  operationId: string | null;
  credentialKind: CredentialKind;
  credentialId: string | null;
  headers: Record<string, string>;
  requestBody: unknown;
  responseBody: unknown;
}

export type RequestLogSink = (entry: RequestLogEntry) => Promise<void>;

export const REDACTED = "[redacted]";

export const INSTANCE_BEARER_FIELDS: readonly string[] = ["request", "claim", "lkh"];

const KEPT_HEADERS = ["idempotency-key", "marquekey-mode", "user-agent"];
const WITH_BODY = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const JSON_TYPE = /^application\/([a-z.+-]*\+)?json/;
const MAX_PRODUCT_ID_LENGTH = 64;
const DECLARED_LENGTH = /^\d{1,15}$/;
const MAX_READ_BYTES = SETTINGS["requestLogs.maxBodyBytes"].schema.maxValue ?? 0;

type RawBody = { text: string } | { unparsed: true; bytes: number | null } | { truncated: true; bytes: number | null };

export function redactFields(value: unknown, secretFields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactFields(item, secretFields));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        secretFields.has(key) ? REDACTED : redactFields(item, secretFields),
      ]),
    );
  }
  return value;
}

function loggedBody(raw: RawBody, secretFields: ReadonlySet<string>, limitBytes: number): unknown {
  if (!("text" in raw)) {
    return raw;
  }
  if (raw.text === "") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.text);
  } catch {
    return { unparsed: true, bytes: Buffer.byteLength(raw.text) };
  }
  const redacted = redactFields(parsed, secretFields);
  const bytes = Buffer.byteLength(JSON.stringify(redacted));
  return bytes > limitBytes ? { truncated: true, bytes } : redacted;
}

async function readUpTo(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks);
    }
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

interface PendingBody {
  body: Promise<RawBody>;
  cancel: () => void;
}

const NO_BODY: PendingBody = { body: Promise.resolve({ text: "" }), cancel: () => {} };

function startReading(request: Request): PendingBody {
  if (!WITH_BODY.has(request.method) || !request.body) {
    return NO_BODY;
  }
  const header = request.headers.get("content-length");
  const bytes = header !== null && DECLARED_LENGTH.test(header) ? Number(header) : null;
  if (!JSON_TYPE.test((request.headers.get("content-type") ?? "").toLowerCase())) {
    return { ...NO_BODY, body: Promise.resolve({ unparsed: true, bytes }) };
  }
  if (bytes !== null && bytes > MAX_READ_BYTES) {
    return { ...NO_BODY, body: Promise.resolve({ truncated: true, bytes }) };
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = request.clone().body?.getReader();
  } catch {
    return NO_BODY;
  }
  if (!reader) {
    return NO_BODY;
  }
  const opened = reader;
  return {
    body: readUpTo(opened, MAX_READ_BYTES)
      .then((read): RawBody => (read ? { text: new TextDecoder().decode(read) } : { truncated: true, bytes }))
      .catch((): RawBody => ({ text: "" })),
    cancel: () => {
      opened.cancel().catch(() => undefined);
    },
  };
}

export function isTestMode(mode: string): boolean {
  return mode !== "live";
}

function isLogged(path: string): boolean {
  return path.startsWith("/v1/") && !path.startsWith("/v1/dev/");
}

function productOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PRODUCT_ID_LENGTH ? value : null;
}

function productOfBody(body: unknown): string | null {
  return body !== null && typeof body === "object" && !Array.isArray(body) && "productId" in body
    ? productOf(body.productId)
    : null;
}

export const requestLogs: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!isLogged(c.req.path)) {
    await next();
    return;
  }
  const deps = c.var.deps;
  const at = deps.now();
  const started = performance.now();
  const pending = startReading(c.req.raw);
  await next();
  try {
    const principal = c.var.principal;
    const instance = c.var.instance ?? (c.error instanceof AppError ? c.error.caller : undefined);
    const caller = instance
      ? {
          vendorId: instance.vendorId,
          resellerId: null,
          licenseId: instance.licenseId,
          mode: instance.mode,
          productId: instance.productId,
          instanceJkt: instance.instanceJkt,
          credentialKind: "instance" as const,
          credentialId: instance.activationId,
        }
      : principal && {
          vendorId: principal.vendorId,
          resellerId: principal.resellerId,
          licenseId: null,
          mode: principal.mode,
          productId: productOf(c.req.param("productId")),
          instanceJkt: null,
          credentialKind: principal.credentialKind,
          credentialId: principal.apiKey?.id ?? principal.session?.id ?? null,
        };
    if (!caller || !isTestMode(caller.mode)) {
      pending.cancel();
      return;
    }
    const request = await pending.body;
    const secretFields = new Set<string>([
      ...(c.var.secretFields ?? []),
      ...(c.req.path.startsWith("/v1/instance/") ? INSTANCE_BEARER_FIELDS : []),
    ]);
    const limitBytes = await instanceSetting(deps.db, "requestLogs.maxBodyBytes");
    const isJson = JSON_TYPE.test(c.res.headers.get("content-type") ?? "");
    const responseText = isJson ? await c.res.clone().text() : "";
    const responseBody = loggedBody({ text: responseText }, secretFields, limitBytes);
    const code =
      c.res.status >= 400 && responseBody !== null && typeof responseBody === "object" && "code" in responseBody
        ? String(responseBody.code)
        : null;
    const requestBody = loggedBody(request, secretFields, limitBytes);
    await deps.requestLog({
      requestId: c.var.requestId,
      productId: caller.productId ?? productOfBody(responseBody),
      resellerId: caller.resellerId,
      licenseId: caller.licenseId,
      instanceJkt: caller.instanceJkt,
      vendorId: caller.vendorId,
      mode: caller.mode,
      at,
      method: c.req.method,
      route: c.req.routePath,
      path: c.req.path,
      status: c.res.status,
      code,
      durationMs: Math.round(performance.now() - started),
      operationId: c.var.operationId ?? null,
      credentialKind: caller.credentialKind,
      credentialId: caller.credentialId,
      headers: Object.fromEntries(
        KEPT_HEADERS.flatMap((name) => {
          const value = c.req.header(name);
          return value === undefined ? [] : [[name, value]];
        }),
      ),
      requestBody,
      responseBody,
    });
  } catch (error) {
    deps.log("request_logs.write_failed", { error: String(error) });
  }
};
