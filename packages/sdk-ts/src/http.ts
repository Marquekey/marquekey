import type { ServerStatus } from "@marquekey/contracts/enums";
import type { TrialRequestBody } from "@marquekey/contracts/instance";
import { FORMAT_LIMITS } from "@marquekey/format/verify";
import type { z } from "zod";
import { contracts, memoized } from "./contracts.ts";
import { ArtifactNotLicensedError, MarquekeyError, sdkError } from "./errors.ts";

export interface Reply {
  status: number;
  text: string;
}

export interface Destination {
  src: string;
  timeoutMs: number;
  graceUntil?: number;
}

export interface Activated {
  activationId: string;
  bundle: string;
  renewAfter: number;
}

export interface CheckIn {
  serverStatus: ServerStatus;
  reason?: string;
  bundle?: string;
  changed: boolean;
  renewAfter: number;
  serverEpoch?: number;
  revocation?: string;
}

export function serverError(status: number): MarquekeyError {
  return sdkError("server_error", { status }, status);
}

export function networkError(destination: Destination): MarquekeyError {
  const { src, graceUntil } = destination;
  return sdkError("network_error", {
    src,
    ...(graceUntil === undefined ? {} : { graceUntil: new Date(graceUntil * 1000).toISOString() }),
  });
}

async function readLimited(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > FORMAT_LIMITS.refreshResponseBytes) {
    await response.body?.cancel();
    throw serverError(response.status);
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader?.read()) {
    size += read.value.byteLength;
    if (size > FORMAT_LIMITS.refreshResponseBytes) {
      await reader?.cancel();
      throw serverError(response.status);
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function send(url: string, init: RequestInit, destination: Destination): Promise<Reply> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(destination.timeoutMs),
    });
  } catch {
    throw networkError(destination);
  }
  const isRedirect = response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
  if (isRedirect) {
    await response.body?.cancel();
    throw serverError(response.status);
  }
  try {
    return { status: response.status, text: await readLimited(response) };
  } catch (error) {
    throw error instanceof MarquekeyError ? error : networkError(destination);
  }
}

export function parsedWith<S extends z.ZodType>(schema: S, reply: Reply): z.infer<S> {
  let value: unknown;
  try {
    value = JSON.parse(reply.text);
  } catch {
    throw serverError(reply.status);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw serverError(reply.status);
  }
  return parsed.data;
}

const ARTIFACT_NOT_LICENSED = "artifact_not_licensed";

function artifactRejection(problem: Record<string, unknown>): { missing: string; upgradeUrl: string | null } | null {
  const { missing, upgradeUrl } = problem;
  if (typeof missing !== "string" || (upgradeUrl !== null && typeof upgradeUrl !== "string")) {
    return null;
  }
  return { missing, upgradeUrl };
}

export function rejection(reply: Reply): MarquekeyError {
  try {
    const problem = parsedWith(contracts().problemSchema, reply);
    const { code, message, nextStep, docUrl } = problem;
    const details = { message, nextStep, docUrl, status: reply.status };
    const artifact = code === ARTIFACT_NOT_LICENSED ? artifactRejection(problem) : null;
    if (artifact !== null) {
      return new ArtifactNotLicensedError(details, artifact.missing, artifact.upgradeUrl);
    }
    return new MarquekeyError(code, details);
  } catch {
    return serverError(reply.status);
  }
}

export function secondsOf(timestamp: string, reply: Reply): number {
  const seconds = Math.floor(Date.parse(timestamp) / 1000);
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    throw serverError(reply.status);
  }
  return seconds;
}

export function readActivated(reply: Reply): Activated {
  const { activationId, bundle, renewAfter, serverTime } = parsedWith(contracts().activateResponseSchema, reply);
  secondsOf(serverTime, reply);
  return { activationId, bundle, renewAfter: secondsOf(renewAfter, reply) };
}

export interface TrialOffer {
  available: boolean;
  days: number | null;
  url: string | null;
}

const trialOfferSchema = memoized(() => {
  const { z } = contracts();
  return z.object({
    available: z.boolean(),
    days: z.number().int().positive().nullable(),
    url: z.string().nullable(),
  });
});

export async function fetchTrialOffer(
  server: string,
  query: { product: string; mode: string },
  destination: Destination,
): Promise<TrialOffer> {
  const url = `${server}/v1/public/products/${encodeURIComponent(query.product)}/trial?mode=${query.mode}`;
  const reply = await send(url, { method: "GET" }, destination);
  if (reply.status !== 200) {
    throw rejection(reply);
  }
  return parsedWith(trialOfferSchema(), reply);
}

export async function postTrialRequest(
  server: string,
  body: TrialRequestBody,
  destination: Destination,
  storeUrl: string,
): Promise<string> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const reply = await send(`${server}/v1/instance/trial/requests`, init, destination);
  if (reply.status !== 201) {
    throw rejection(reply);
  }
  const { url } = parsedWith(contracts().trialRequestCreatedSchema, reply);
  if (!url.startsWith(`${storeUrl}#id=`)) {
    throw serverError(reply.status);
  }
  return url;
}

export function readCheckIn(reply: Reply, kind: "refresh" | "heartbeat"): CheckIn {
  const body = parsedWith(
    kind === "refresh" ? contracts().refreshResponseSchema : contracts().heartbeatResponseSchema,
    reply,
  );
  const { renewAfter, serverTime, relay: _relay, ...check } = body;
  secondsOf(serverTime, reply);
  return { ...check, renewAfter: secondsOf(renewAfter, reply) };
}

const clockSkewSchema = memoized(() => {
  const { problemSchema, timestampSchema, z } = contracts();
  return problemSchema.extend({ code: z.literal("clock_skew"), serverTime: timestampSchema });
});

export function skewedServerTime(reply: Reply): number | null {
  if (reply.status !== 401) {
    return null;
  }
  try {
    return secondsOf(parsedWith(clockSkewSchema(), reply).serverTime, reply);
  } catch {
    return null;
  }
}

export function isTransient(error: unknown): boolean {
  if (!(error instanceof MarquekeyError)) {
    return false;
  }
  const status = error.status ?? 0;
  return error.code === "network_error" || status === 429 || status >= 500;
}
