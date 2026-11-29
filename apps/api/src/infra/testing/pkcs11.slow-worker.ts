import type { Pkcs11Request } from "../runtime/pkcs11.worker.ts";

declare const self: Worker;

const pause = new Int32Array(new SharedArrayBuffer(4));

self.onmessage = ({ data }: MessageEvent<Pkcs11Request>) => {
  Atomics.wait(pause, 0, 0, Number(data.target.keyLabel));
  self.postMessage({ id: data.id, value: Uint8Array.of(data.id) });
};
