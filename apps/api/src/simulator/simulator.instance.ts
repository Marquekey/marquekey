import { parseBundle, parseCompactJws, signInstanceRequest } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { type License, type LicenseStorage, Marquekey } from "@marquekey/sdk";

export const SIMULATED_ORIGIN = "http://127.0.0.1:1";

export interface SimulatedInstance {
  license: License;
  storage: LicenseStorage;
}

export interface CallStats {
  calls: number;
  latenciesMs: number[];
}

export class Bridge {
  readonly stats: CallStats = { calls: 0, latenciesMs: [] };
  isDown = false;
  readonly #forward: (request: Request) => Promise<Response>;
  readonly #origins: ReadonlySet<string>;
  #real: typeof fetch | null = null;

  constructor(forward: (request: Request) => Promise<Response>, origins: readonly string[]) {
    this.#forward = forward;
    this.#origins = new Set([SIMULATED_ORIGIN, ...origins]);
  }

  async send(request: Request): Promise<Response> {
    if (this.isDown) {
      throw new TypeError("fetch failed");
    }
    const started = performance.now();
    try {
      return await this.#forward(request);
    } finally {
      this.stats.calls += 1;
      this.stats.latenciesMs.push(performance.now() - started);
    }
  }

  measure<T>(work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    return work().finally(() => {
      this.stats.calls += 1;
      this.stats.latenciesMs.push(performance.now() - started);
    });
  }

  install(): void {
    const real = globalThis.fetch;
    this.#real = real;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return this.#origins.has(new URL(request.url).origin) ? this.send(request) : real(input, init);
    }) as typeof fetch;
  }

  restore(): void {
    if (this.#real !== null) {
      globalThis.fetch = this.#real;
      this.#real = null;
    }
  }
}

export async function startInstance(product: string, publicKey: string, now: () => Date): Promise<SimulatedInstance> {
  const storage = Marquekey.memoryStorage();
  const license = await Marquekey.load({
    product,
    publicKey,
    server: SIMULATED_ORIGIN,
    storage,
    autoRefresh: false,
    clock: () => now().getTime(),
  });
  return { license, storage };
}

interface Stored {
  identity: { x: string; d: string };
  epoch: number;
  bundle: string;
}

export async function heartbeat(
  bridge: Bridge,
  instance: SimulatedInstance,
  now: Date,
  usage: Record<string, number>,
): Promise<number> {
  const saved = JSON.parse((await instance.storage.read())?.data ?? "{}") as Stored;
  const jwk = { kty: "OKP", crv: "Ed25519", x: saved.identity.x } as const;
  const privateKey = await crypto.subtle.importKey("jwk", { ...jwk, d: saved.identity.d }, { name: "Ed25519" }, false, [
    "sign",
  ]);
  const license = parseCompactJws(parseBundle(saved.bundle, "license+jwt").leaf, "license+jwt").payload as {
    sub: string;
  };
  const body = JSON.stringify({ usage });
  const url = `${SIMULATED_ORIGIN}/v1/instance/heartbeat`;
  const headers = await signInstanceRequest({
    method: "POST",
    url,
    body,
    license: license.sub,
    epoch: saved.epoch,
    jwk,
    privateKey,
    now: numericDate(now),
  });
  const reply = await bridge.send(
    new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }),
  );
  await reply.arrayBuffer();
  return reply.status;
}
