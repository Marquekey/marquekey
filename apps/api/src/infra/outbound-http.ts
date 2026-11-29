import { lookup } from "node:dns/promises";
import { once } from "node:events";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, isIPv4, isIPv6 } from "node:net";
import { Readable } from "node:stream";
import type { Db, Tx } from "@marquekey/db";
import { withoutZone } from "./cidr.ts";
import { readSettings } from "./settings.ts";

export const MARQUEKEY_USER_AGENT = "marquekey/0.1.0";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type OutboundErrorCode = "unreachable" | "invalid_response" | "address_not_allowed";

export class OutboundError extends Error {
  readonly code: OutboundErrorCode;

  constructor(code: OutboundErrorCode, detail: string) {
    super(detail);
    this.code = code;
  }
}

export interface OutboundLimits {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
}

export interface OutboundNetwork {
  resolve: (hostname: string) => Promise<string[]>;
  isAllowed: (address: string, allowPrivate: boolean, allowOwnAddresses?: boolean) => boolean;
  connectTo: (address: string, port: number) => { host: string; port: number };
  plainHttpAllowlist: ReadonlySet<string>;
  ca?: string;
  limits: () => Promise<OutboundLimits>;
}

interface OutboundInit {
  method?: string | undefined;
  headers?: HeadersInit | undefined;
  body?: string | Uint8Array | ArrayBuffer | URLSearchParams | ReadableStream | null | undefined;
  redirect?: RequestRedirect | undefined;
  signal?: AbortSignal | null | undefined;
  maxRedirects?: number | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  allowPrivate?: boolean | undefined;
  allowHttp?: boolean | undefined;
  allowPublicHttp?: boolean | undefined;
  allowOwnAddresses?: boolean | undefined;
  stream?: boolean | undefined;
  ca?: string | undefined;
}

interface TargetPolicy {
  allowPrivate: boolean;
  allowHttp: boolean;
  allowPublicHttp?: boolean | undefined;
  allowOwnAddresses?: boolean | undefined;
}

export type OutboundFetch = (input: string | URL, init?: OutboundInit) => Promise<Response>;

export interface OutboundHttp {
  network: OutboundNetwork;
  fetch: OutboundFetch;
  allowsPlainHttp: (url: URL) => boolean;
  checkTarget: (url: URL, policy: TargetPolicy) => Promise<void>;
}

const BLOCKED_IPV4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4Number(address: string): number {
  return address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

function isPublicIpv4(value: number): boolean {
  return BLOCKED_IPV4.every(([network, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(value / size) !== Math.floor(ipv4Number(network) / size);
  });
}

function ipv6Hextets(address: string): number[] {
  const dotted = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  const tail = dotted?.[2] ? ipv4Number(dotted[2]) : null;
  const text = dotted ? `${dotted[1]}0:0` : address;
  const [head = "", rest] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const missing = rest === undefined ? 0 : 8 - left.length - right.length;
  const hextets = [...left, ...Array(missing).fill("0"), ...right].map((part) => Number.parseInt(part, 16));
  if (tail !== null) {
    hextets[6] = Math.floor(tail / 65_536);
    hextets[7] = tail % 65_536;
  }
  return hextets;
}

export function canonicalAddress(address: string): string {
  const bare = withoutZone(address);
  if (!isIPv6(bare)) {
    return bare;
  }
  const hextets = ipv6Hextets(bare);
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = hextets;
  const isCompatible = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && (h5 === 0 || h5 === 0xffff);
  const isNat64 = h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;
  if (isCompatible || isNat64) {
    return [h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff].join(".");
  }
  return hextets.map((hextet) => hextet.toString(16)).join(":");
}

export function isPublicAddress(address: string): boolean {
  const canonical = canonicalAddress(address);
  if (isIPv4(canonical)) {
    return isPublicIpv4(ipv4Number(canonical));
  }
  if (!isIPv6(canonical)) {
    return false;
  }
  const [h0 = 0, h1 = 0, h2 = 0] = ipv6Hextets(canonical);
  if (h0 === 0x2002) {
    return isPublicIpv4(h1 * 65_536 + h2);
  }
  const isGlobalUnicast = h0 >= 0x2000 && h0 <= 0x3fff;
  const isProtocolAssignment = h0 === 0x2001 && h1 < 0x200;
  const isDocumentation = (h0 === 0x2001 && h1 === 0xdb8) || h0 === 0x3fff;
  return isGlobalUnicast && !isProtocolAssignment && !isDocumentation;
}

const METADATA_IPV6 = canonicalAddress("fd00:ec2::254");

export function isPrivateAddress(address: string): boolean {
  const canonical = canonicalAddress(address);
  if (isIPv4(canonical)) {
    const value = ipv4Number(canonical);
    return [
      ["10.0.0.0", 8],
      ["172.16.0.0", 12],
      ["192.168.0.0", 16],
    ].some(([network, bits]) => {
      const size = 2 ** (32 - Number(bits));
      return Math.floor(value / size) === Math.floor(ipv4Number(String(network)) / size);
    });
  }
  return isIPv6(canonical) && /^f[cd][0-9a-f]{2}:/.test(canonical) && canonical !== METADATA_IPV6;
}

export function isSharedAddress(address: string): boolean {
  const canonical = canonicalAddress(address);
  return (
    isIPv4(canonical) && Math.floor(ipv4Number(canonical) / 2 ** 22) === Math.floor(ipv4Number("100.64.0.0") / 2 ** 22)
  );
}

function defaultPort(url: URL): number {
  return Number(url.port) || (url.protocol === "https:" ? 443 : 80);
}

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

function isAllowlisted(network: OutboundNetwork, url: URL): boolean {
  return network.plainHttpAllowlist.has(`${hostOf(url)}:${defaultPort(url)}`);
}

function untilAborted(signal: AbortSignal, hostname: string): Promise<never> {
  return new Promise((_resolve, reject) => {
    const fail = () => reject(new OutboundError("unreachable", `no answer from ${hostname} in time`));
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
  });
}

function failure(error: unknown): OutboundError {
  return error instanceof OutboundError ? error : new OutboundError("unreachable", String(error));
}

async function resolveTarget(
  network: OutboundNetwork,
  url: URL,
  policy: TargetPolicy,
  deadline: AbortSignal,
): Promise<string> {
  const hostname = hostOf(url);
  const allowlisted = isAllowlisted(network, url);
  const isPlainAllowed = url.protocol === "http:" && (allowlisted || policy.allowHttp || policy.allowPublicHttp);
  if (url.protocol !== "https:" && !isPlainAllowed) {
    throw new OutboundError("unreachable", `only https URLs are allowed: ${url.origin}`);
  }
  const addresses = isIP(hostname)
    ? [hostname]
    : await Promise.race([network.resolve(hostname).catch(() => []), untilAborted(deadline, hostname)]);
  const [address] = addresses;
  if (!address) {
    throw new OutboundError("unreachable", `${hostname} does not resolve`);
  }
  const isResolvedAllowlisted = addresses.every((candidate) =>
    network.plainHttpAllowlist.has(`${canonicalAddress(candidate)}:${defaultPort(url)}`),
  );
  if (allowlisted || isResolvedAllowlisted) {
    return address;
  }
  const isAllowed = (candidate: string) =>
    network.isAllowed(candidate, policy.allowPrivate, policy.allowOwnAddresses ?? false);
  if (!addresses.every(isAllowed)) {
    throw new OutboundError("address_not_allowed", `${hostname} resolves to an address that is not allowed`);
  }
  if (url.protocol === "http:" && !policy.allowPublicHttp && !addresses.every(isPrivateAddress)) {
    throw new OutboundError(
      "address_not_allowed",
      `plain http is only allowed toward a private address: ${url.origin}`,
    );
  }
  return address;
}

export function createOutboundHttp(network: OutboundNetwork): OutboundHttp {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one request and its redirects read top to bottom, with every check of spec 09, section 13, in order
  const outboundFetch: OutboundFetch = async (input, init) => {
    let url = new URL(input);
    let current = init;
    const policy = {
      allowPrivate: init?.allowPrivate ?? false,
      allowHttp: init?.allowHttp ?? false,
      allowPublicHttp: init?.allowPublicHttp ?? false,
      allowOwnAddresses: init?.allowOwnAddresses ?? false,
    };
    const limits = await network.limits();
    const maxRedirects = init?.maxRedirects ?? limits.maxRedirects;
    const maxBytes = init?.maxBytes ?? limits.maxBytes;
    const deadline = AbortSignal.any([
      AbortSignal.timeout(init?.timeoutMs ?? limits.timeoutMs),
      ...(init?.signal ? [init.signal] : []),
    ]);
    for (let redirects = 0; ; redirects++) {
      const hostname = hostOf(url);
      const address = await resolveTarget(network, url, policy, deadline);
      if (current?.body instanceof ReadableStream) {
        throw new OutboundError("invalid_response", "streamed request bodies are not supported");
      }
      let body = current?.body instanceof ArrayBuffer ? new Uint8Array(current.body) : current?.body;
      if (body instanceof URLSearchParams) {
        body = body.toString();
      }
      const headers: Record<string, string> = {};
      new Headers(current?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      headers.host = url.host;
      headers["user-agent"] = MARQUEKEY_USER_AGENT;
      const target = network.connectTo(address, defaultPort(url));
      const request = (url.protocol === "https:" ? https : http).request({
        host: target.host,
        port: target.port,
        method: current?.method ?? "GET",
        path: `${url.pathname}${url.search}`,
        headers,
        agent: false,
        signal: deadline,
        ...(isIP(hostname) ? {} : { servername: hostname }),
        ...(network.ca ? { ca: network.ca } : {}),
        ...(init?.ca ? { ca: init.ca } : {}),
      });
      request.on("error", () => {});
      request.end(body ?? undefined);
      const [response] = (await Promise.race([
        once(request, "response").catch((error: unknown) => {
          throw failure(error);
        }),
        untilAborted(deadline, hostname),
      ])) as [IncomingMessage];
      if (deadline.aborted) {
        throw new OutboundError("unreachable", `no answer from ${hostname} in time`);
      }
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        for (const item of [value ?? []].flat()) {
          responseHeaders.append(key, item);
        }
      }
      const status = response.statusCode ?? 502;
      const isEmpty = status === 204 || status === 304;
      const location = responseHeaders.get("location");
      const isFinal = current?.redirect === "manual" || !REDIRECT_STATUSES.has(status) || !location;
      if (isFinal && current?.stream && !isEmpty) {
        return new Response(Readable.toWeb(response.on("error", () => {})) as unknown as ReadableStream, {
          status,
          headers: responseHeaders,
        });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.on("error", () => {})) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) {
          response.destroy();
          throw new OutboundError("invalid_response", "the response is larger than allowed");
        }
        chunks.push(chunk as Buffer);
      }
      if (isFinal) {
        return new Response(isEmpty ? null : Buffer.concat(chunks), { status, headers: responseHeaders });
      }
      if (redirects >= maxRedirects) {
        throw new OutboundError("invalid_response", "too many redirects");
      }
      const next = new URL(location ?? "", url);
      const sameOriginHeaders = new Headers(current?.headers);
      if (next.origin !== url.origin) {
        for (const name of ["authorization", "proxy-authorization", "cookie"]) {
          sameOriginHeaders.delete(name);
        }
      }
      url = next;
      const keepsMethod = status === 307 || status === 308;
      current = keepsMethod
        ? { ...current, headers: sameOriginHeaders }
        : { ...current, headers: sameOriginHeaders, method: "GET", body: null };
    }
  };
  return {
    network,
    fetch: async (input, init) =>
      outboundFetch(input, init).catch((error: unknown) => {
        throw failure(error);
      }),
    allowsPlainHttp: (url) => url.protocol === "http:" && isAllowlisted(network, url),
    checkTarget: async (url, policy) => {
      const { timeoutMs } = await network.limits();
      await resolveTarget(network, url, policy, AbortSignal.timeout(timeoutMs)).catch((error: unknown) => {
        throw failure(error);
      });
    },
  };
}

export async function outboundLimits(db: Db | Tx): Promise<OutboundLimits> {
  const settings = await readSettings(db, [
    "outbound.timeoutSeconds",
    "outbound.maxResponseKb",
    "outbound.maxRedirects",
  ]);
  return {
    timeoutMs: settings["outbound.timeoutSeconds"] * 1000,
    maxBytes: settings["outbound.maxResponseKb"] * 1024,
    maxRedirects: settings["outbound.maxRedirects"],
  };
}

export function publicOutboundNetwork(options: {
  blockedAddresses: () => readonly string[];
  plainHttpAllowlist: readonly string[];
  labResolve?: ((hostname: string) => Promise<string[]>) | undefined;
  ca?: string | undefined;
  limits: () => Promise<OutboundLimits>;
}): OutboundNetwork {
  return {
    ...(options.ca ? { ca: options.ca } : {}),
    resolve: async (hostname) => {
      const lab = (await options.labResolve?.(hostname)) ?? [];
      if (lab.length > 0) {
        return lab;
      }
      return (await lookup(hostname, { all: true })).map((entry) => entry.address);
    },
    isAllowed: (address, allowPrivate, allowOwnAddresses = false) =>
      (allowOwnAddresses ||
        !options.blockedAddresses().some((blocked) => canonicalAddress(blocked) === canonicalAddress(address))) &&
      (isPublicAddress(address) || (allowPrivate && (isPrivateAddress(address) || isSharedAddress(address)))),
    connectTo: (address, port) => ({ host: address, port }),
    plainHttpAllowlist: new Set(options.plainHttpAllowlist),
    limits: options.limits,
  };
}
