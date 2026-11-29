import { isIP } from "node:net";
import { SIMULATOR_ADDRESS_PATTERN } from "@marquekey/platform/simulator/simulator.contract";

export const CLIENT_IP_HEADER = "x-internal-client-ip";
const IPV6_KEPT_GROUPS = 3;

export function hasBearerToken(headers: Headers): boolean {
  return /^bearer\s/i.test(headers.get("authorization") ?? "");
}

export function bearerTokenOf(headers: Headers): string {
  return headers.get("authorization")?.match(/^bearer\s+(\S+)$/i)?.[1] ?? "";
}

export function isSimulatorAddress(address: string): boolean {
  return SIMULATOR_ADDRESS_PATTERN.test(address);
}

export function simulatorAddress(runId: string): string {
  return `simulator:${runId}`;
}

export function clientIp(headers: Headers | undefined, simulatorRun?: string): string {
  if (simulatorRun !== undefined && isSimulatorAddress(simulatorAddress(simulatorRun))) {
    return simulatorAddress(simulatorRun);
  }
  const fromHeader = headers?.get(CLIENT_IP_HEADER) ?? "unknown";
  return isSimulatorAddress(fromHeader) ? "unknown" : fromHeader;
}

export function withClientIp(request: Request, socketIp: string | undefined, trustedProxyHops = 0): Request {
  const headers = new Headers(request.headers);
  let forwarded: string | undefined;
  if (socketIp !== undefined && trustedProxyHops > 0) {
    const hops = (request.headers.get("x-forwarded-for") ?? "")
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean);
    const candidate = hops.length >= trustedProxyHops ? hops[hops.length - trustedProxyHops] : undefined;
    forwarded = candidate && isIP(candidate) !== 0 ? candidate : undefined;
  }
  const ip = forwarded ?? socketIp;
  headers.set(CLIENT_IP_HEADER, ip?.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1") ?? "unknown");
  return new Request(request, { headers });
}

export function ipv6Groups(ip: string): string[] {
  const [head = "", tail = ""] = ip.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const missing = ip.includes("::") ? Math.max(8 - headGroups.length - tailGroups.length, 0) : 0;
  return [...headGroups, ...Array.from({ length: missing }, () => "0"), ...tailGroups];
}

export function rateLimitAddress(ip: string): string {
  if (isSimulatorAddress(ip)) {
    return ip;
  }
  if (!ip.includes(":")) {
    return ip;
  }
  const mappedIpv4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mappedIpv4) {
    return mappedIpv4;
  }
  const prefix = ipv6Groups(ip)
    .slice(0, 4)
    .map((group) => Number.parseInt(group || "0", 16).toString(16));
  return `${prefix.join(":")}::/64`;
}

export function truncatedIp(ip: string): string | null {
  if (isSimulatorAddress(ip)) {
    return null;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return `${ip.split(".").slice(0, 3).join(".")}.0/24`;
  }
  if (!ip.includes(":")) {
    return null;
  }
  const groups = ipv6Groups(ip)
    .slice(0, IPV6_KEPT_GROUPS)
    .map((group) => Number.parseInt(group || "0", 16).toString(16));
  return `${groups.join(":")}::/48`;
}
