import { afterAll, expect, test } from "bun:test";
import type { Db } from "@marquekey/db";
import { signInstanceRequest } from "@marquekey/format/sign";
import { drizzle } from "drizzle-orm/postgres-js";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { useHarness } from "../infra/testing.ts";
import { activationFixtures, type Instance, type Licensed, newInstance } from "./testing/activations.fixtures.ts";

const harness = useHarness("actqueries");
const fixtures = activationFixtures(harness);
const PUBLIC_URL = "http://localhost";

function recordingDb(url: string) {
  const seen: string[] = [];
  const connection = drizzle(url, {
    logger: {
      logQuery(query, params) {
        if (!params.some((param) => String(param).startsWith("requestLogs."))) {
          seen.push(query);
        }
      },
    },
  });
  const db: Db = connection;
  return {
    db,
    async queriesOf<T>(run: () => Promise<T>): Promise<{ result: T; queries: string[] }> {
      const before = seen.length;
      const result = await run();
      return { result, queries: seen.slice(before) };
    },
    close: () => connection.$client.end({ timeout: 5 }),
  };
}

let opened: { probe: ReturnType<typeof recordingDb>; client: ReturnType<typeof harness.withRoutes> } | null = null;

function counted() {
  if (opened === null) {
    const probe = recordingDb(harness.config.DATABASE_URL);
    opened = { probe, client: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.apiDeps, db: probe.db }) };
  }
  return opened;
}

afterAll(async () => {
  await opened?.probe.close();
});

async function activated(setup: Licensed, instance: Instance) {
  const { token } = await fixtures.activationRequest(setup, instance);
  const response = await harness.request(null, "POST", "/v1/instance/activate", { request: token });
  expect(response.status).toBe(201);
}

async function signedCall(setup: Licensed, instance: Instance, path: string, body: unknown) {
  const headers = await signInstanceRequest({
    method: "POST",
    url: `${PUBLIC_URL}${path}`,
    body: JSON.stringify(body),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: fixtures.now(),
  });
  return counted().client.request(null, "POST", path, body, { headers });
}

test("a heartbeat makes at most 45 queries and a refresh that signs at most 55", async () => {
  const setup = await fixtures.licensed();
  const instance = await newInstance();
  await activated(setup, instance);
  const { probe } = counted();
  harness.clock.advance(1000);
  const beat = await probe.queriesOf(() =>
    signedCall(setup, instance, "/v1/instance/heartbeat", { usage: { seats: 1 } }),
  );
  expect(beat.result.json).toMatchObject({ serverStatus: "active", changed: false });
  harness.clock.advance(61_000);
  const refreshed = await probe.queriesOf(() =>
    signedCall(setup, instance, "/v1/instance/refresh", { usage: { seats: 2 } }),
  );
  expect(refreshed.result.json).toMatchObject({ serverStatus: "active", changed: true, bundle: expect.any(String) });
  expect(beat.queries.length).toBeLessThanOrEqual(45);
  expect(refreshed.queries.length).toBeLessThanOrEqual(55);
});
