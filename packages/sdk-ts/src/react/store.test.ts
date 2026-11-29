import { afterEach, describe, expect, test } from "bun:test";
import { licenseStateRoute } from "./route.ts";
import { createLicenseStore, type LicenseEventSource, parsePublicState } from "./store.ts";

const PUBLIC = {
  state: "valid",
  features: ["sso"],
  limits: { seats: 5 },
  upgradeUrls: { default: "https://acme.test/upgrade" },
  expiresAt: null,
  graceUntil: null,
};

function fakeFetch(bodies: unknown[]) {
  const calls: string[] = [];
  const request = (async (input: string) => {
    calls.push(input);
    const body = bodies.shift();
    return body instanceof Error ? Promise.reject(body) : Response.json(body, { status: body === null ? 500 : 200 });
  }) as unknown as typeof fetch;
  return { request, calls };
}

class FakeStream implements LicenseEventSource {
  listeners = new Map<string, () => void>();
  closed = false;
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
  }
}

const globals = globalThis as Record<string, unknown>;

afterEach(() => {
  globals.window = undefined;
  globals.document = undefined;
});

describe("the license store", () => {
  test("a fetch that throws synchronously does not stop the next refresh", async () => {
    let calls = 0;
    const request = (() => {
      calls += 1;
      if (calls === 1) {
        throw new Error("sync");
      }
      return Promise.resolve(Response.json(PUBLIC));
    }) as unknown as typeof fetch;
    const store = createLicenseStore({ source: "/api/license", fetch: request });
    await store.refresh();
    expect(store.getSnapshot().status).toBe("error");
    await store.refresh();
    expect(calls).toBe(2);
    expect(store.getSnapshot()).toEqual({ status: "ready", license: PUBLIC as never });
  });

  test("loads the state from the vendor endpoint", async () => {
    const { request, calls } = fakeFetch([PUBLIC]);
    const store = createLicenseStore({ source: "/api/license", fetch: request });
    expect(store.getSnapshot()).toEqual({ status: "loading", license: null });
    await store.refresh();
    expect(calls).toEqual(["/api/license"]);
    expect(store.getSnapshot()).toEqual({ status: "ready", license: PUBLIC as never });
  });

  test("keeps the last state when a refresh fails and reports an error when there is none", async () => {
    const { request } = fakeFetch([new Error("offline"), PUBLIC, null, { state: "valid" }]);
    const store = createLicenseStore({ source: "/l", fetch: request });
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ status: "error", license: null });
    await store.refresh();
    expect(store.getSnapshot().status).toBe("ready");
    await store.refresh();
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ status: "ready", license: PUBLIC as never });
  });

  test("shares one request between concurrent refreshes and notifies subscribers", async () => {
    const { request, calls } = fakeFetch([PUBLIC, PUBLIC]);
    const store = createLicenseStore({ source: "/l", fetch: request });
    let notified = 0;
    const stop = store.subscribe(() => {
      notified += 1;
    });
    await Promise.all([store.refresh(), store.refresh()]);
    expect(calls).toHaveLength(1);
    expect(notified).toBe(1);
    stop();
    await store.refresh();
    expect(notified).toBe(1);
  });

  test("refreshes on window focus and when the page becomes visible, and stops after cleanup", async () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    globals.window = win;
    globals.document = doc;
    const { request, calls } = fakeFetch([PUBLIC, PUBLIC, PUBLIC, PUBLIC]);
    const store = createLicenseStore({ source: "/l", fetch: request });
    const stop = store.start();
    await store.refresh();
    win.dispatchEvent(new Event("focus"));
    await store.refresh();
    doc.dispatchEvent(new Event("visibilitychange"));
    await store.refresh();
    expect(calls).toHaveLength(3);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toHaveLength(3);
    stop();
    win.dispatchEvent(new Event("focus"));
    expect(calls).toHaveLength(3);
  });

  test("refreshes when the server stream announces a change and closes it on cleanup", async () => {
    const stream = new FakeStream();
    const { request, calls } = fakeFetch([PUBLIC, PUBLIC]);
    const store = createLicenseStore({
      source: "/l",
      events: "/api/license/events",
      fetch: request,
      createEventSource: () => stream,
    });
    const stop = store.start();
    await store.refresh();
    stream.listeners.get("change")?.();
    await store.refresh();
    expect(calls).toHaveLength(2);
    stop();
    expect(stream.closed).toBe(true);
  });

  test("starts from the initial state without waiting", () => {
    const store = createLicenseStore({ source: "/l", initial: PUBLIC as never });
    expect(store.getSnapshot().status).toBe("ready");
  });
});

describe("parsePublicState", () => {
  test("rejects shapes that are not the public state", () => {
    expect(parsePublicState(PUBLIC)).not.toBeNull();
    expect(parsePublicState(null)).toBeNull();
    expect(parsePublicState({ ...PUBLIC, state: "other" })).toBeNull();
    expect(parsePublicState({ ...PUBLIC, features: [1] })).toBeNull();
    expect(parsePublicState({ ...PUBLIC, limits: { seats: "5" } })).toBeNull();
  });
});

describe("licenseStateRoute", () => {
  test("answers the public state as uncached JSON without secrets", async () => {
    const license = { state: "unlicensed", details: null, upgradeUrl: () => null, has: () => false, limit: () => 0 };
    const response = licenseStateRoute({ license: license as never })();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      state: "unlicensed",
      features: [],
      limits: {},
      upgradeUrls: {},
      expiresAt: null,
      graceUntil: null,
    });
  });
});
