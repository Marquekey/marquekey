import { expect, test } from "bun:test";
import { connectTo, firstHostUrl, isMultiHost, jobsDatabase } from "./client.ts";

const socketOf = (client: ReturnType<typeof connectTo>) => (client.options as { socket?: unknown }).socket;

const ONE = "postgres://marquekey:p%40ss,word@db-a:5432/marquekey?sslmode=require";
const SEVERAL =
  "postgres://marquekey:p%40ss,word@db-a:5432,db-b:5433/marquekey?target_session_attrs=read-write&sslmode=require";

test("several hosts are told apart from a single host, even with a comma in the password", () => {
  expect(isMultiHost(ONE)).toBe(false);
  expect(isMultiHost(SEVERAL)).toBe(true);
  expect(isMultiHost("postgresql://db-a,db-b/marquekey")).toBe(true);
  expect(isMultiHost("postgres://db-a/marquekey")).toBe(false);
});

test("the first host of a URL leaves a single host untouched", () => {
  expect(firstHostUrl(ONE)).toBe(ONE);
  expect(firstHostUrl(SEVERAL)).toBe(
    "postgres://marquekey:p%40ss,word@db-a:5432/marquekey?target_session_attrs=read-write&sslmode=require",
  );
});

test("a single host keeps the plain client: no socket of its own and no external pool for the jobs", async () => {
  const single = connectTo(ONE, { max: 1 });
  expect(socketOf(single)).toBeFalsy();
  expect(single.options.host).toEqual(["db-a"]);
  expect(single.options.port).toEqual([5432]);
  expect(jobsDatabase(ONE, 2)).toBeNull();
  await single.end({ timeout: 0 });
});

test("several hosts pick their host with their own socket and without the session target of the driver", async () => {
  const client = connectTo(SEVERAL, { max: 1 });
  expect(socketOf(client)).toBeFunction();
  expect(client.options.target_session_attrs).toBeFalsy();
  expect(client.options.ssl).toBe("require");
  await client.end({ timeout: 0 });
});

const LIVE = new URL(process.env.DATABASE_URL ?? "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey_test");
const UNROUTABLE = ["10.255.255.1:5432", "10.255.255.2:5432"];

function withHosts(hosts: string[]) {
  return `postgres://${LIVE.username}:${LIVE.password}@${hosts.join(",")}${LIVE.pathname}`;
}

test("a host that does not answer does not hold the connection beyond connect_timeout", async () => {
  const client = connectTo(withHosts([UNROUTABLE[0] as string, LIVE.host]), { max: 1, connect_timeout: 2 });
  const started = performance.now();
  const [row] = await client<{ one: number }[]>`select 1 as one`;
  expect(row?.one).toBe(1);
  expect(performance.now() - started).toBeLessThan(2_500);
  await client.end({ timeout: 1 });
});

test("when no host answers the query fails within connect_timeout, not once per host", async () => {
  const client = connectTo(withHosts(UNROUTABLE), { max: 1, connect_timeout: 1 });
  const started = performance.now();
  await expect(client`select 1`).rejects.toThrow();
  expect(performance.now() - started).toBeLessThan(2_500);
  await client.end({ timeout: 1 });
}, 10_000);
