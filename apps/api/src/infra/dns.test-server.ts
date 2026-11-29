import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { after } from "node:test";
import * as packet from "dns-packet";
import type { DnsNetwork } from "./dns.ts";
import { isPublicAddress } from "./outbound-http.ts";

export interface TestRecord {
  name: string;
  type: "A" | "AAAA" | "NS" | "TXT" | "CAA";
  data: string;
}

type ServerMode = "normal" | "down" | "lame" | "non-authoritative" | "truncated";

interface Forgery {
  kind: "wrong-id" | "wrong-question" | "wrong-type";
  txt: string;
}

interface TestServer {
  socket: Socket;
  port: number;
  zones: Map<string, TestRecord[]>;
  queries: number;
  mode: ServerMode;
  forgery: Forgery | null;
  held: (() => void)[] | null;
}

const NXDOMAIN = 3;
const NOT_AUTHORITATIVE = ~packet.AUTHORITATIVE_ANSWER;
const REFUSED = 5;

function isAtOrBelow(name: string, zone: string): boolean {
  return zone === "" || name === zone || name.endsWith(`.${zone}`);
}

function toAnswer(record: TestRecord): packet.Answer {
  if (record.type === "CAA") {
    return { type: "CAA", name: record.name, ttl: 60, data: { flags: 0, tag: "issue", value: record.data } };
  }
  return { type: record.type, name: record.name, ttl: 60, data: record.data };
}

function answerFor(server: TestServer, question: packet.Question): packet.Packet {
  const name = question.name.toLowerCase().replace(/\.$/, "");
  const zone = [...server.zones.keys()]
    .filter((candidate) => isAtOrBelow(name, candidate))
    .sort((a, b) => b.length - a.length)[0];
  const records = zone === undefined ? undefined : server.zones.get(zone);
  if (zone === undefined || !records) {
    return { flags: REFUSED };
  }
  const glue = (targets: string[]) =>
    records.filter((r) => (r.type === "A" || r.type === "AAAA") && targets.includes(r.name)).map(toAnswer);
  const cut = records
    .filter((r) => r.type === "NS" && r.name !== zone && isAtOrBelow(name, r.name))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (cut) {
    const delegation = records.filter((r) => r.type === "NS" && r.name === cut.name);
    return {
      flags: 0,
      authorities: delegation.map(toAnswer),
      additionals: glue(delegation.map((r) => r.data)),
    };
  }
  const answers = records
    .filter(
      (r) =>
        r.type === question.type && (r.name === name || (r.name.startsWith("*.") && name.endsWith(r.name.slice(1)))),
    )
    .map((r) => ({ ...r, name }));
  if (answers.length > 0) {
    return {
      flags: packet.AUTHORITATIVE_ANSWER,
      answers: answers.map(toAnswer),
      additionals: question.type === "NS" ? glue(answers.map((r) => r.data)) : [],
    };
  }
  const exists = name === zone || records.some((r) => isAtOrBelow(r.name, name));
  return {
    flags: packet.AUTHORITATIVE_ANSWER | (exists ? 0 : NXDOMAIN),
    authorities: [
      {
        type: "SOA",
        name: zone || ".",
        ttl: 60,
        data: {
          mname: `ns.${zone}`,
          rname: `hostmaster.${zone}`,
          serial: 1,
          refresh: 60,
          retry: 60,
          expire: 600,
          minimum: 60,
        },
      },
    ],
  };
}

function forge(forgery: Forgery, id: number, question: packet.Question): Buffer {
  const forgedQuestion: packet.Question = {
    ...question,
    name: forgery.kind === "wrong-question" ? `other.${question.name}` : question.name,
    type: forgery.kind === "wrong-type" ? "A" : question.type,
  };
  return packet.encode({
    type: "response",
    id: forgery.kind === "wrong-id" ? (id + 1) % 65_536 : id,
    flags: packet.AUTHORITATIVE_ANSWER,
    questions: [forgedQuestion],
    answers: [{ type: "TXT", name: question.name, ttl: 60, data: forgery.txt }],
  });
}

export async function startTestDns() {
  const servers = new Map<string, TestServer>();
  after(() => {
    for (const server of servers.values()) {
      server.socket.close();
    }
  });

  const network: DnsNetwork = {
    roots: [],
    endpoint: (address) => {
      const server = servers.get(address);
      if (!server) {
        throw new Error(`no test DNS server for ${address}`);
      }
      return { host: "127.0.0.1", port: server.port };
    },
    isAllowed: isPublicAddress,
  };

  async function serve(address: string, zones: Record<string, TestRecord[]>) {
    const socket = createSocket("udp4");
    const server: TestServer = {
      socket,
      port: 0,
      zones: new Map(Object.entries(zones)),
      queries: 0,
      mode: "normal",
      forgery: null,
      held: null,
    };
    socket.on("message", (message, remote) => {
      server.queries++;
      const query = packet.decode(message);
      const [question] = query.questions ?? [];
      if (server.mode === "down" || !question) {
        return;
      }
      const reply = server.mode === "lame" ? { flags: 0 } : answerFor(server, question);
      const flags = (reply.flags ?? 0) & (server.mode === "non-authoritative" ? NOT_AUTHORITATIVE : -1);
      const tc = server.mode === "truncated" ? packet.TRUNCATED_RESPONSE : 0;
      const response = packet.encode({
        ...reply,
        flags: flags | tc,
        type: "response",
        id: query.id,
        questions: [question],
      });
      const forged = server.forgery ? forge(server.forgery, query.id ?? 0, question) : null;
      const send = () => {
        if (forged) {
          socket.send(forged, remote.port, remote.address);
        }
        socket.send(response, remote.port, remote.address);
      };
      if (server.held) {
        server.held.push(send);
        return;
      }
      send();
    });
    socket.bind(0, "127.0.0.1");
    await once(socket, "listening");
    server.port = socket.address().port;
    servers.set(address, server);
    return server;
  }

  function records(address: string, zone: string): TestRecord[] {
    const found = servers.get(address)?.zones.get(zone);
    if (!found) {
      throw new Error(`no zone ${zone} at ${address}`);
    }
    return found;
  }

  function server(address: string): TestServer {
    const found = servers.get(address);
    if (!found) {
      throw new Error(`no test DNS server for ${address}`);
    }
    return found;
  }

  return { network, serve, records, server };
}
