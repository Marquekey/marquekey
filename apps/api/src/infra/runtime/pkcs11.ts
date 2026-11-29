import type { Pkcs11Request } from "./pkcs11.worker.ts";

export type { Pkcs11Algorithm } from "./pkcs11.worker.ts";

export class Pkcs11Failure extends Error {}

interface Queued {
  request: Pkcs11Request;
  timeoutMs: number;
  resolve: (value: Uint8Array | null) => void;
  reject: (error: Pkcs11Failure) => void;
}

interface Answer {
  id: number;
  value?: Uint8Array | null;
  failed?: boolean;
}

type Request = Pkcs11Request extends infer R ? (R extends unknown ? Omit<R, "id"> : never) : never;

export function pkcs11Client(workerUrl: URL) {
  const queue: Queued[] = [];
  let current: (Queued & { timer: ReturnType<typeof setTimeout> }) | null = null;
  let worker: Worker | null = null;
  let nextId = 0;

  const failAll = () => {
    worker?.terminate();
    worker = null;
    const failed = current ? [current, ...queue.splice(0)] : queue.splice(0);
    if (current) {
      clearTimeout(current.timer);
      current = null;
    }
    for (const entry of failed) {
      entry.reject(new Pkcs11Failure("the pkcs11 module did not answer"));
    }
  };

  const workerOf = (): Worker => {
    if (worker) {
      return worker;
    }
    const started = new Worker(workerUrl);
    (started as unknown as { unref(): void }).unref();
    started.onmessage = ({ data }: MessageEvent<Answer>) => {
      const entry = current;
      if (!entry || entry.request.id !== data.id) {
        return;
      }
      clearTimeout(entry.timer);
      current = null;
      if (data.failed) {
        entry.reject(new Pkcs11Failure("the pkcs11 module refused the call"));
      } else {
        entry.resolve(data.value ?? null);
      }
      next();
    };
    started.onerror = failAll;
    worker = started;
    return started;
  };

  const next = () => {
    const entry = current ? undefined : queue.shift();
    if (!entry) {
      return;
    }
    current = { ...entry, timer: setTimeout(failAll, entry.timeoutMs) };
    workerOf().postMessage(entry.request);
  };

  return (request: Request, timeoutMs: number): Promise<Uint8Array | null> =>
    new Promise((resolve, reject) => {
      nextId += 1;
      queue.push({ request: { ...request, id: nextId } as Pkcs11Request, timeoutMs, resolve, reject });
      next();
    });
}

export const pkcs11Call = pkcs11Client(new URL("./pkcs11.worker.ts", import.meta.url));
