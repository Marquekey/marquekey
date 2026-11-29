import { createSocket } from "node:dgram";
import { once } from "node:events";
import { isIPv4 } from "node:net";
import type { Db, Tx } from "@marquekey/db";
import * as packet from "dns-packet";
import { isPublicAddress } from "./outbound-http.ts";
import { readSettings } from "./settings.ts";

export interface DnsNetwork {
  roots: string[];
  endpoint: (address: string) => { host: string; port: number };
  isAllowed: (address: string) => boolean;
}

export interface DnsLimits {
  queryTimeoutMs: number;
  deadlineMs: number;
  maxQueries: number;
  maxReferrals: number;
  maxDepth: number;
}

export const TXT_CHECK_REASONS = [
  "txt_missing",
  "nxdomain",
  "not_a_zone",
  "nameserver_not_public",
  "nameserver_unresolved",
  "unreachable",
  "not_authoritative",
  "dns_error",
  "reserved_domain",
  "verification_failed",
] as const;

type TxtCheckReason = (typeof TXT_CHECK_REASONS)[number];

export interface NameserverCheck {
  name: string;
  address: string | null;
  found: boolean;
  error: TxtCheckReason | null;
}

export interface DomainTxtCheck {
  verified: boolean;
  reason: TxtCheckReason | null;
  zone: string;
  scope: "zone" | "host";
  nameservers: NameserverCheck[];
}

interface Nameserver {
  name: string;
  addresses: string[];
}

interface Walk {
  network: DnsNetwork;
  limits: DnsLimits;
  queries: number;
  deadline: number;
  addresses: Map<string, string[]>;
  resolving: Set<string>;
}

type RecordType = "A" | "AAAA" | "NS" | "TXT";

const ROOT_SERVERS = [
  "198.41.0.4",
  "170.247.170.2",
  "192.33.4.12",
  "199.7.91.13",
  "192.203.230.10",
  "192.5.5.241",
  "192.112.36.4",
  "198.97.190.53",
  "192.36.148.17",
  "192.58.128.30",
  "193.0.14.129",
  "199.7.83.42",
  "202.12.27.33",
];
const UDP_PAYLOAD_SIZE = 1232;
const NXDOMAIN = 3;

class DnsLookupError extends Error {
  readonly reason: TxtCheckReason;
  readonly zone: string | null;
  readonly nameserver: string | null;

  constructor(reason: TxtCheckReason, context: { zone?: string; nameserver?: string } = {}) {
    super(reason);
    this.reason = reason;
    this.zone = context.zone ?? null;
    this.nameserver = context.nameserver ?? null;
  }
}

export function publicDnsNetwork(): DnsNetwork {
  return {
    roots: ROOT_SERVERS,
    endpoint: (address) => ({ host: address, port: 53 }),
    isAllowed: isPublicAddress,
  };
}

export async function dnsLimits(db: Db | Tx): Promise<DnsLimits> {
  const settings = await readSettings(db, [
    "domains.dnsQueryTimeoutSeconds",
    "domains.dnsDeadlineSeconds",
    "domains.dnsMaxQueries",
    "domains.dnsMaxReferrals",
    "domains.dnsMaxDepth",
  ]);
  return {
    queryTimeoutMs: settings["domains.dnsQueryTimeoutSeconds"] * 1000,
    deadlineMs: settings["domains.dnsDeadlineSeconds"] * 1000,
    maxQueries: settings["domains.dnsMaxQueries"],
    maxReferrals: settings["domains.dnsMaxReferrals"],
    maxDepth: settings["domains.dnsMaxDepth"],
  };
}

export function normalizeHostname(name: string): string {
  return name.trim().toLowerCase().replace(/\.$/, "");
}

function isAtOrBelow(name: string, zone: string): boolean {
  return zone === "" || name === zone || name.endsWith(`.${zone}`);
}

function isAuthoritative(response: packet.Packet): boolean {
  return ((response.flags ?? 0) & packet.AUTHORITATIVE_ANSWER) !== 0;
}

async function ask(walk: Walk, address: string, name: string, type: RecordType): Promise<packet.Packet | null> {
  if (walk.queries >= walk.limits.maxQueries || performance.now() > walk.deadline) {
    throw new DnsLookupError("dns_error");
  }
  walk.queries++;
  const { host, port } = walk.network.endpoint(address);
  const id = crypto.getRandomValues(new Uint16Array(1))[0] ?? 0;
  const socket = createSocket(isIPv4(host) ? "udp4" : "udp6");
  const signal = AbortSignal.timeout(walk.limits.queryTimeoutMs);
  try {
    const query = packet.encode({
      type: "query",
      id,
      flags: 0,
      questions: [{ type, name }],
      additionals: [
        {
          type: "OPT",
          name: ".",
          udpPayloadSize: UDP_PAYLOAD_SIZE,
          extendedRcode: 0,
          ednsVersion: 0,
          flags: 0,
          flag_do: false,
          options: [],
        },
      ],
    });
    socket.connect(port, host);
    await once(socket, "connect", { signal });
    socket.send(query);
    for (;;) {
      const [message] = (await once(socket, "message", { signal })) as [Buffer];
      let response: packet.DecodedPacket;
      try {
        response = packet.decode(message);
      } catch {
        continue;
      }
      const [question] = response.questions ?? [];
      const isAnswerToQuery =
        response.id === id &&
        response.flag_qr &&
        normalizeHostname(question?.name ?? "") === name &&
        question?.type === type;
      if (isAnswerToQuery) {
        return response.flag_tc ? null : response;
      }
    }
  } catch {
    return null;
  } finally {
    socket.close();
  }
}

interface Answer {
  response: packet.Packet | null;
  address: string | null;
  delegation: packet.Answer[];
  isLame: boolean;
}

async function askAny(
  walk: Walk,
  servers: Nameserver[],
  question: { name: string; type: RecordType; zone: string },
  depth: number,
): Promise<Answer> {
  const { name, type, zone } = question;
  let isLame = false;
  for (const server of servers) {
    const known = server.addresses.length > 0 ? server.addresses : await addressesOf(walk, server.name, depth + 1);
    const addresses = known.filter(walk.network.isAllowed).toSorted((a, b) => Number(isIPv4(b)) - Number(isIPv4(a)));
    for (const address of addresses) {
      const response = await ask(walk, address, name, type);
      const rcode = (response?.flags ?? 0) & 0xf;
      const delegation = (response?.authorities ?? []).filter((record) => {
        const owner = normalizeHostname(record.name);
        return record.type === "NS" && owner !== zone && isAtOrBelow(owner, zone) && isAtOrBelow(name, owner);
      });
      const isReferral = response !== null && !isAuthoritative(response) && (response.answers ?? []).length === 0;
      const isUsable =
        response !== null &&
        (rcode === 0 || rcode === NXDOMAIN) &&
        (isAuthoritative(response) || (isReferral && delegation.length > 0));
      if (isUsable) {
        return { response, address, delegation: isReferral ? delegation : [], isLame: false };
      }
      isLame ||= response !== null && rcode === 0;
    }
  }
  return { response: null, address: null, delegation: [], isLame };
}

function nameserversOf(records: packet.Answer[], glue: packet.Answer[], bailiwick: string): Nameserver[] {
  const names = new Set<string>();
  return records.flatMap((record) => {
    if (record.type !== "NS" || names.has(normalizeHostname(record.data))) {
      return [];
    }
    names.add(normalizeHostname(record.data));
    const name = normalizeHostname(record.data);
    const addresses = isAtOrBelow(name, bailiwick)
      ? glue.flatMap((extra) =>
          (extra.type === "A" || extra.type === "AAAA") && normalizeHostname(extra.name) === name ? [extra.data] : [],
        )
      : [];
    return [{ name, addresses }];
  });
}

async function iterate(walk: Walk, name: string, type: RecordType, depth: number, stopAtDelegation: boolean) {
  let zone = "";
  let servers: Nameserver[] = [{ name: "", addresses: walk.network.roots }];
  for (let referrals = 0; referrals < walk.limits.maxReferrals; referrals++) {
    const { response, delegation } = await askAny(walk, servers, { name, type, zone }, depth);
    if (!response) {
      return null;
    }
    const owner = normalizeHostname(delegation[0]?.name ?? "");
    if (!owner) {
      return { response, zone, servers, isDelegation: false };
    }
    servers = nameserversOf(
      delegation.filter((record) => normalizeHostname(record.name) === owner),
      response.additionals ?? [],
      zone,
    );
    zone = owner;
    if (stopAtDelegation && owner === name) {
      return { response, zone, servers, isDelegation: true };
    }
  }
  throw new DnsLookupError("dns_error");
}

async function addressesOf(walk: Walk, name: string, depth: number): Promise<string[]> {
  const known = walk.addresses.get(name);
  if (known) {
    return known;
  }
  if (depth > walk.limits.maxDepth || walk.resolving.has(name)) {
    return [];
  }
  walk.resolving.add(name);
  const found: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    const result = await iterate(walk, name, type, depth, false);
    const answers = result && isAuthoritative(result.response) ? (result.response.answers ?? []) : [];
    found.push(
      ...answers.flatMap((record) =>
        record.type === type && normalizeHostname(record.name) === name ? [record.data] : [],
      ),
    );
  }
  walk.resolving.delete(name);
  walk.addresses.set(name, found);
  return found;
}

async function zoneCut(
  walk: Walk,
  name: string,
): Promise<{ isZone: true; nameservers: Nameserver[] } | { isZone: false; enclosing: string }> {
  const found = await iterate(walk, name, "NS", 0, true);
  if (!found) {
    throw new DnsLookupError("unreachable", { zone: name });
  }
  const { response } = found;
  if (((response.flags ?? 0) & 0xf) === NXDOMAIN) {
    throw new DnsLookupError("nxdomain", { zone: name });
  }
  if (found.isDelegation) {
    return { isZone: true, nameservers: found.servers };
  }
  const apex = (response.answers ?? []).filter(
    (record) => record.type === "NS" && normalizeHostname(record.name) === name,
  );
  if (apex.length > 0) {
    return { isZone: true, nameservers: nameserversOf(apex, response.additionals ?? [], found.zone) };
  }
  const soa = (response.authorities ?? []).find((record) => record.type === "SOA");
  return { isZone: false, enclosing: soa ? normalizeHostname(soa.name) : found.zone };
}

export async function verifyDomainTxt(
  network: DnsNetwork,
  hostname: string,
  name: string,
  expected: string,
  limits: DnsLimits,
): Promise<DomainTxtCheck> {
  const walk: Walk = {
    network,
    limits,
    queries: 0,
    deadline: performance.now() + limits.deadlineMs,
    addresses: new Map(),
    resolving: new Set(),
  };
  let zone = hostname;
  let scope: DomainTxtCheck["scope"] = "zone";
  try {
    let cut = await zoneCut(walk, hostname);
    if (!cut.isZone) {
      zone = cut.enclosing;
      scope = "host";
      if (!isAtOrBelow(hostname, zone) || !zone.includes(".")) {
        throw new DnsLookupError("not_a_zone", { zone });
      }
      cut = await zoneCut(walk, zone);
    }
    if (!cut.isZone) {
      throw new DnsLookupError("not_a_zone", { zone });
    }
    const { nameservers } = cut;
    for (const server of nameservers) {
      if (server.addresses.length === 0) {
        server.addresses = await addressesOf(walk, server.name, 1);
      }
      if (server.addresses.length === 0) {
        throw new DnsLookupError("nameserver_unresolved", { zone, nameserver: server.name });
      }
      if (!server.addresses.every(network.isAllowed)) {
        throw new DnsLookupError("nameserver_not_public", { zone, nameserver: server.name });
      }
    }
    const results = await Promise.all(
      nameservers.map(async (server): Promise<NameserverCheck> => {
        const answer = await askAny(walk, [server], { name, type: "TXT", zone }, limits.maxDepth);
        if (!answer.response) {
          return {
            name: server.name,
            address: null,
            found: false,
            error: answer.isLame ? "not_authoritative" : "unreachable",
          };
        }
        const isFound = (answer.response.answers ?? []).some(
          (record) =>
            record.type === "TXT" &&
            normalizeHostname(record.name) === name &&
            [record.data].flat().join("") === expected,
        );
        return { name: server.name, address: answer.address, found: isFound, error: isFound ? null : "txt_missing" };
      }),
    );
    const failed = results.find((result) => result.error);
    return { verified: !failed, reason: failed?.error ?? null, zone, scope, nameservers: results };
  } catch (error) {
    if (!(error instanceof DnsLookupError)) {
      throw error;
    }
    const nameservers = error.nameserver
      ? [{ name: error.nameserver, address: null, found: false, error: error.reason }]
      : [];
    return { verified: false, reason: error.reason, zone: error.zone ?? zone, scope, nameservers };
  }
}

export async function lookupTxt(
  network: DnsNetwork,
  name: string,
  limits: DnsLimits,
): Promise<{ found: boolean; records: string[] } | null> {
  const walk: Walk = {
    network,
    limits,
    queries: 0,
    deadline: performance.now() + limits.deadlineMs,
    addresses: new Map(),
    resolving: new Set(),
  };
  try {
    const result = await iterate(walk, normalizeHostname(name), "TXT", 0, false);
    if (!result || !isAuthoritative(result.response)) {
      return null;
    }
    const records = (result.response.answers ?? []).flatMap((record) =>
      record.type === "TXT" && normalizeHostname(record.name) === normalizeHostname(name)
        ? [[record.data].flat().join("")]
        : [],
    );
    return { found: records.length > 0, records };
  } catch (error) {
    if (error instanceof DnsLookupError) {
      return null;
    }
    throw error;
  }
}
