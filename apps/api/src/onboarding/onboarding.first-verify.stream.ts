import type { Deps, Principal } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { instanceSetting } from "../infra/settings.ts";
import { firstVerifyChannel, firstVerifyState } from "./onboarding.first-verify.ts";

export async function openFirstVerifyStream(
  deps: Deps,
  principal: Principal,
  productId: string,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  await ownedProduct(deps.db, principal, productId);
  const keepAliveSeconds = await instanceSetting(deps.db, "onboarding.streamKeepAliveSeconds");
  const encoder = new TextEncoder();
  let output: ReadableStreamDefaultController<Uint8Array> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let unlisten: (() => Promise<void>) | null = null;
  let isClosed = false;
  let early: string | null = null;

  const close = (isCancelled = false) => {
    if (isClosed) {
      return;
    }
    isClosed = true;
    if (timer) {
      clearInterval(timer);
    }
    void unlisten?.().catch((error: unknown) => deps.log("onboarding.unlisten_failed", failureOf(error)));
    if (!isCancelled) {
      output?.close();
    }
  };
  const write = (text: string) => {
    if (!isClosed) {
      output?.enqueue(encoder.encode(text));
    }
  };
  const measured = (data: string) => {
    write(`event: first_verify\ndata: ${data}\n\n`);
    close();
  };

  unlisten = await deps.listen(firstVerifyChannel(principal.vendorId, productId), (payload) => {
    if (payload === null) {
      return;
    }
    if (output) {
      measured(payload);
    } else {
      early = payload;
    }
  });
  const state = await firstVerifyState(deps.db, principal.vendorId, productId).catch((error: unknown) => {
    close(true);
    throw error;
  });
  signal.addEventListener("abort", () => close(true), { once: true });
  return new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller;
      const known =
        early ??
        (state.isMeasured ? JSON.stringify({ elapsedSeconds: state.elapsedSeconds, source: state.source }) : null);
      if (known !== null) {
        measured(known);
        return;
      }
      write("event: waiting\ndata: {}\n\n");
      timer = setInterval(() => write(": keep-alive\n\n"), keepAliveSeconds * 1000);
    },
    cancel: () => close(true),
  });
}
