import { isIPv4, isIPv6 } from "node:net";

interface Range {
  version: 4 | 6;
  start: bigint;
  end: bigint;
}

const IPV6_BITS = 128;
const IPV4_BITS = 32;

function ipv4Value(address: string): bigint {
  return address.split(".").reduce((value, octet) => value * 256n + BigInt(octet), 0n);
}

function ipv6Value(address: string): bigint {
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array(missing).fill("0"), ...right].reduce(
    (value, hextet) => value * 65_536n + BigInt(Number.parseInt(hextet, 16)),
    0n,
  );
}

export function withoutZone(address: string): string {
  return (address.split("%")[0] ?? "").toLowerCase();
}

function normalize(address: string): string {
  const bare = withoutZone(address);
  return bare.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? bare;
}

export function parseCidr(text: string): Range | null {
  const [address = "", bitsText] = text.split("/");
  const canonical = normalize(address);
  const isV4 = isIPv4(canonical);
  const isEmbeddedIpv4 = canonical.includes(":") && canonical.includes(".");
  if ((!isV4 && !isIPv6(canonical)) || isEmbeddedIpv4 || (bitsText !== undefined && !/^\d{1,3}$/.test(bitsText))) {
    return null;
  }
  const version = isV4 ? 4 : 6;
  const width = version === 4 ? IPV4_BITS : IPV6_BITS;
  const bits = bitsText === undefined ? width : Number(bitsText);
  if (bits > width) {
    return null;
  }
  const value = version === 4 ? ipv4Value(canonical) : ipv6Value(canonical);
  const size = 1n << BigInt(width - bits);
  const start = (value / size) * size;
  return { version, start, end: start + size - 1n };
}

export function cidrOverlaps(a: string, b: string): boolean {
  const first = parseCidr(a);
  const second = parseCidr(b);
  return (
    first !== null &&
    second !== null &&
    first.version === second.version &&
    first.start <= second.end &&
    second.start <= first.end
  );
}

export function cidrIsWithin(inner: string, outer: string): boolean {
  const small = parseCidr(inner);
  const large = parseCidr(outer);
  return (
    small !== null &&
    large !== null &&
    small.version === large.version &&
    large.start <= small.start &&
    small.end <= large.end
  );
}
