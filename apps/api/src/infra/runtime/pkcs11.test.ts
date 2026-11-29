import { expect, test } from "bun:test";
import { Pkcs11Failure, pkcs11Client } from "./pkcs11.ts";

const target = (delayMs: number) => ({ modulePath: "", tokenLabel: "", pin: "", keyLabel: String(delayMs) });

test("requests waiting behind a slow call do not time out while the module answers each within the timeout", async () => {
  const call = pkcs11Client(new URL("../testing/pkcs11.slow-worker.ts", import.meta.url));
  const answers = await Promise.all(
    [1, 2, 3].map(() => call({ op: "publicKey", algorithm: "ed25519", target: target(150) }, 300)),
  );
  expect(answers.map((answer) => answer?.length)).toEqual([1, 1, 1]);
});

test("a call that passes its timeout fails the pending calls and the next call starts a new worker", async () => {
  const call = pkcs11Client(new URL("../testing/pkcs11.slow-worker.ts", import.meta.url));
  const settled = await Promise.allSettled([
    call({ op: "publicKey", algorithm: "ed25519", target: target(400) }, 100),
    call({ op: "publicKey", algorithm: "ed25519", target: target(10) }, 100),
  ]);
  expect(settled.map((result) => result.status === "rejected" && result.reason instanceof Pkcs11Failure)).toEqual([
    true,
    true,
  ]);
  expect((await call({ op: "publicKey", algorithm: "ed25519", target: target(10) }, 300))?.length).toBe(1);
});
