import { afterAll, beforeAll, beforeEach } from "bun:test";
import { createTestDatabase } from "@marquekey/db/testing/database";
import { migrateRootForTests } from "@marquekey/db/testing/root.database";
import { createApp } from "../app.ts";
import type { App, Deps } from "./context.ts";
import { createDb } from "./db.ts";

export const ORIGIN = "http://localhost";
const HOOK_TIMEOUT_MS = 120_000;
const FIXED_NOW = new Date("2026-01-01T00:00:00Z");
export const OWNER = { email: "owner@example.com", password: "a long enough password" };

export interface Caller {
  jar: Map<string, string>;
}

interface Response<T> {
  status: number;
  json: T;
}

export interface RootHarness {
  app: App;
  deps: Deps;
  clock: { now: Date };
  request: <T = Record<string, unknown>>(
    who: Caller | null,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response<T>>;
  owner: () => Promise<Caller>;
}

async function send<T>(
  app: App,
  who: Caller | null,
  init: { method: string; path: string; body?: unknown; headers?: Record<string, string> },
): Promise<Response<T>> {
  const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
  if (who?.jar.size) {
    headers.cookie = [...who.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await app.request(init.path.startsWith("http") ? init.path : `${ORIGIN}${init.path}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  for (const cookie of who ? response.headers.getSetCookie() : []) {
    const pair = cookie.split(";")[0] ?? "";
    const at = pair.indexOf("=");
    const value = pair.slice(at + 1);
    if (value === "" || /max-age=0/i.test(cookie)) {
      who?.jar.delete(pair.slice(0, at));
    } else {
      who?.jar.set(pair.slice(0, at), value);
    }
  }
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : null) as T };
}

export function rootHarness(label: string): RootHarness {
  const harness = {} as RootHarness;
  let close: () => Promise<void> = async () => {};
  beforeAll(async () => {
    const database = await createTestDatabase(label);
    await migrateRootForTests(database.url);
    const pool = createDb(database.url);
    const clock = { now: FIXED_NOW };
    const deps: Deps = { db: pool.db, config: { DATABASE_URL: database.url, PORT: 0 }, now: () => clock.now };
    const app = createApp(deps);
    let owner: Caller | null = null;
    close = async () => {
      await pool.close();
      await database.drop();
    };
    Object.assign(harness, {
      app,
      deps,
      clock,
      request: (who, method, path, body, headers) => send(app, who, { method, path, body, headers }),
      owner: async () => {
        if (!owner) {
          owner = { jar: new Map() };
          const created = await send(app, owner, { method: "POST", path: "/v1/setup", body: OWNER });
          if (created.status !== 201) {
            throw new Error(`setup failed with ${created.status}`);
          }
        }
        return owner;
      },
    } satisfies RootHarness);
  }, HOOK_TIMEOUT_MS);
  beforeEach(() => {
    harness.clock.now = FIXED_NOW;
  });
  afterAll(() => close(), HOOK_TIMEOUT_MS);
  return harness;
}
