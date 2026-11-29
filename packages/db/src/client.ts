import { connect as openSocket, type Socket } from "node:net";
import { Duplex } from "node:stream";
import postgres, { type Options, type PostgresType, type Sql } from "postgres";

const CONNECTION_URL = /^(postgres(?:ql)?:\/\/(?:[^@/]*@)?)([^/?]*)(.*)$/;
const SESSION_TARGET = "target_session_attrs";
const OPENS_TRANSACTION = /^\s*begin\b/i;

type ClientOptions = Options<Record<string, PostgresType>>;

function hostsOf(url: string): string[] {
  return url.match(CONNECTION_URL)?.[2]?.split(",") ?? [];
}

export const isMultiHost = (url: string) => hostsOf(url).length > 1;

export function firstHostUrl(url: string): string {
  return url.replace(CONNECTION_URL, (_all, head: string, hosts: string, tail: string) => {
    return `${head}${hosts.split(",")[0]}${tail}`;
  });
}

function urlOfHost(url: string, host: string): URL {
  const single = new URL(url.replace(CONNECTION_URL, (_all, head: string, _hosts, tail: string) => head + host + tail));
  single.searchParams.delete(SESSION_TARGET);
  return single;
}

const SECOND_MS = 1000;

async function acceptsWrites(url: URL, connectTimeout: number | undefined): Promise<boolean> {
  const probe = postgres(url.toString(), {
    max: 1,
    onnotice: () => {},
    fetch_types: false,
    ...(connectTimeout === undefined ? {} : { connect_timeout: connectTimeout }),
  });
  try {
    const [state] = await probe<{ writable: boolean }[]>`
      select current_setting('transaction_read_only') = 'off' as writable`;
    return state?.writable === true;
  } catch {
    return false;
  } finally {
    await probe.end({ timeout: 1 }).catch(() => {});
  }
}

function socketTo(url: URL, connectTimeout: number | undefined): Promise<Socket> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const socket = openSocket({ host, port: Number(url.port || 5432) });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const timer =
      connectTimeout === undefined
        ? undefined
        : setTimeout(
            () => fail(new Error(`no answer from ${host} in ${connectTimeout} s`)),
            connectTimeout * SECOND_MS,
          );
    socket.once("error", fail);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      resolve(Object.assign(socket, { host, port: socket.remotePort }));
    });
  });
}

function refusedSocket(): Duplex {
  return new Duplex({
    read() {},
    write(_chunk, _encoding, done) {
      done(Object.assign(new Error("no database host accepts writes"), { code: "NO_WRITABLE_HOST" }));
    },
  });
}

async function writableIndex(hosts: URL[], connectTimeout: number | undefined): Promise<number> {
  return Promise.any(
    hosts.map(async (host, index) => {
      if (await acceptsWrites(host, connectTimeout)) {
        return index;
      }
      throw new Error(`${host.hostname} does not accept writes`);
    }),
  );
}

function writableHostSocket(url: string, connectTimeout: number | undefined) {
  const hosts = hostsOf(url).map((host) => urlOfHost(url, host));
  return async () => {
    const index = await writableIndex(hosts, connectTimeout).catch(() => null);
    if (index === null) {
      return refusedSocket();
    }
    return socketTo(hosts[index] as URL, connectTimeout).catch(() => refusedSocket());
  };
}

export function connectTo(url: string, options: ClientOptions = {}): Sql {
  if (!isMultiHost(url)) {
    return postgres(url, options);
  }
  const [first = ""] = hostsOf(url);
  return postgres(urlOfHost(url, first).toString(), {
    ...options,
    socket: writableHostSocket(url, options.connect_timeout),
  } as ClientOptions);
}

export function singleConnection(url: string): Sql {
  return connectTo(url, { max: 1, onnotice: () => {} });
}

export async function withConnection<T>(url: string, run: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = singleConnection(url);
  try {
    return await run(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export function jobsDatabase(url: string, max: number) {
  if (!isMultiHost(url)) {
    return null;
  }
  const client = connectTo(url, { max, onnotice: () => {} });
  return {
    db: {
      executeSql: async (text: string, values: unknown[] = []) => {
        const result: unknown[] = OPENS_TRANSACTION.test(text)
          ? await withConnection(url, (connection) => connection.unsafe(text))
          : await client.unsafe(text, values as never[]);
        return { rows: (Array.isArray(result[0]) ? result.at(-1) : result) as unknown[] };
      },
    },
    close: () => client.end({ timeout: 5 }),
  };
}
